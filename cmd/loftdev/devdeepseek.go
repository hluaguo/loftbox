package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"time"

	"loftbox/gateway"
	"loftbox/internal/shared/addr"
	"loftbox/internal/shared/httpx"
	"loftbox/internal/shared/secret"
)

type devGatewayControl struct {
	client *http.Client
	base   string
	token  secret.Value
}

func runDevDeepSeekModels(ctx context.Context, e *env, args []string) error {
	if len(args) != 0 {
		return errors.New("usage: loftdev dev-deepseek-models")
	}
	dir := os.Getenv("CREDENTIALS_DIRECTORY")
	if dir == "" {
		return errors.New("dev-deepseek-models runs inside the DeepSeek dev host's boot service")
	}
	token, err := secret.ReadFile(filepath.Join(dir, "gateway-admin.token"))
	if err != nil {
		return fmt.Errorf("read dev gateway control credential: %w", err)
	}
	client := httpx.Client(5 * time.Second)
	defer client.CloseIdleConnections()
	ctl := devGatewayControl{client: client, token: token, base: addr.Loopback(addr.GatewayControlPort).URL()}
	var defaults gateway.Defaults
	var lastErr error
	if err := e.waitFor(ctx, 30*time.Second, func(ctx context.Context) bool {
		lastErr = ctl.request(ctx, http.MethodGet, "/control/defaults", nil, &defaults)
		return lastErr == nil
	}); err != nil {
		return fmt.Errorf("wait for dev gateway control: %w", errors.Join(err, lastErr))
	}
	return ctl.enableDeepSeek(ctx, defaults)
}

func (g devGatewayControl) request(ctx context.Context, method, path string, in, out any) error {
	var body io.Reader
	if in != nil {
		raw, err := json.Marshal(in)
		if err != nil {
			return fmt.Errorf("encode gateway %s: %w", path, err)
		}
		body = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, g.base+path, body)
	if err != nil {
		return err
	}
	g.token.SetHeader(req.Header, "Authorization", "Bearer ")
	if in != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := g.client.Do(req)
	if err != nil {
		return fmt.Errorf("gateway %s %s: %w", method, path, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode/100 != 2 {
		return fmt.Errorf("gateway %s %s: HTTP %d", method, path, resp.StatusCode)
	}
	if out != nil {
		if err := json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(out); err != nil {
			return fmt.Errorf("decode gateway %s: %w", path, err)
		}
	}
	return nil
}

func preferDeepSeek(models []string) []string {
	preferred := []string{deepSeekModel}
	for _, model := range models {
		if model != deepSeekModel {
			preferred = append(preferred, model)
		}
	}
	return preferred
}

func (g devGatewayControl) enableDeepSeek(ctx context.Context, defaults gateway.Defaults) error {
	preferred := preferDeepSeek(defaults.Models)
	if !slices.Equal(preferred, defaults.Models) {
		defaults.Models = preferred
		if err := g.request(ctx, http.MethodPut, "/control/defaults", defaults, nil); err != nil {
			return fmt.Errorf("enable default DeepSeek Flash model: %w", err)
		}
	}
	var keys []gateway.Key
	if err := g.request(ctx, http.MethodGet, "/control/keys", nil, &keys); err != nil {
		return err
	}
	for _, key := range keys {
		if slices.Contains(key.AllowedModels, deepSeekModel) {
			continue
		}
		patch := map[string][]string{"allowedModels": append(key.AllowedModels, deepSeekModel)}
		if err := g.request(ctx, http.MethodPatch, "/control/keys/"+key.Tenant.String(), patch, nil); err != nil {
			return fmt.Errorf("enable DeepSeek Flash for %s: %w", key.Tenant, err)
		}
	}
	return nil
}
