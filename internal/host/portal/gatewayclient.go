package portal

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"

	"loftbox/internal/shared/secret"
	"loftbox/internal/shared/tenant"
)

type gatewayClient struct {
	base   string
	token  secret.Value
	client *http.Client
}

type keyInfo struct {
	Tenant        tenant.ID `json:"tenant"`
	AllowedModels []string  `json:"allowedModels"`
	BudgetUSD     float64   `json:"budgetUsd"`
	SpentUSD      float64   `json:"spentUsd"`
	Disabled      bool      `json:"disabled"`
}

func (g *gatewayClient) do(ctx context.Context, method, path string, body any) (*http.Response, error) {
	var r io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return nil, fmt.Errorf("encode %s: %w", path, err)
		}
		r = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, g.base+path, r)
	if err != nil {
		return nil, fmt.Errorf("gateway request: %w", err)
	}
	g.token.SetHeader(req.Header, "Authorization", "Bearer ")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := g.client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("gateway %s %s: %w", method, path, err)
	}
	if resp.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		resp.Body.Close()
		return nil, fmt.Errorf("gateway %s %s: %d %s", method, path, resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	return resp, nil
}

func (g *gatewayClient) issueKey(ctx context.Context, id tenant.ID) (secret.Value, error) {
	resp, err := g.do(ctx, http.MethodPost, "/control/keys/"+string(id), nil)
	if err != nil {
		return secret.Value{}, err
	}
	defer resp.Body.Close()
	return secret.Read(resp.Body, 4096)
}

func (g *gatewayClient) models(ctx context.Context, id tenant.ID) ([]byte, error) {
	resp, err := g.do(ctx, http.MethodGet, "/control/keys/"+string(id)+"/models", nil)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, fmt.Errorf("read models: %w", err)
	}
	return data, nil
}

func (g *gatewayClient) setDisabled(ctx context.Context, id tenant.ID, disabled bool) error {
	resp, err := g.do(ctx, http.MethodPatch, "/control/keys/"+string(id), map[string]bool{"disabled": disabled})
	if err != nil {
		return err
	}
	return resp.Body.Close()
}

func (g *gatewayClient) deleteKey(ctx context.Context, id tenant.ID) error {
	resp, err := g.do(ctx, http.MethodDelete, "/control/keys/"+string(id), nil)
	if err != nil {
		return err
	}
	return resp.Body.Close()
}

func (g *gatewayClient) keys(ctx context.Context) (map[tenant.ID]keyInfo, error) {
	resp, err := g.do(ctx, http.MethodGet, "/control/keys", nil)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	var list []keyInfo
	if err := json.NewDecoder(resp.Body).Decode(&list); err != nil {
		return nil, fmt.Errorf("decode keys: %w", err)
	}
	out := make(map[tenant.ID]keyInfo, len(list))
	for _, k := range list {
		out[k.Tenant] = k
	}
	return out, nil
}

func (g *gatewayClient) proxy(w http.ResponseWriter, r *http.Request, path string) {
	req, err := http.NewRequestWithContext(r.Context(), r.Method, g.base+path, http.MaxBytesReader(w, r.Body, 1<<20))
	if err != nil {
		http.Error(w, "bad request", http.StatusBadRequest)
		return
	}
	req.URL.RawQuery = r.URL.RawQuery
	req.Header.Set("Content-Type", r.Header.Get("Content-Type"))
	g.token.SetHeader(req.Header, "Authorization", "Bearer ")
	resp, err := g.client.Do(req)
	if err != nil {
		http.Error(w, "gateway unavailable", http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()
	w.Header().Set("Content-Type", resp.Header.Get("Content-Type"))
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(resp.StatusCode)
	_, _ = io.Copy(w, io.LimitReader(resp.Body, 16<<20))
}
