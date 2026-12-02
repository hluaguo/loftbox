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
