package gateway_test

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"loftbox/gateway"
)

func BenchmarkEgressPolicyOpenRouter(b *testing.B) {
	dir := b.TempDir()
	tokenFile := filepath.Join(dir, "token")
	if err := os.WriteFile(tokenFile, []byte("benchmark-token"), 0600); err != nil {
		b.Fatal(err)
	}
	g, err := gateway.New(b.Context(), gateway.Config{
		DB:             filepath.Join(dir, "gateway.db"),
		AdminTokenFile: tokenFile, EgressTokenFile: tokenFile,
		Providers: []gateway.Provider{{Name: "openrouter", Keyless: true}},
		Defaults:  gateway.Defaults{BudgetReset: gateway.Monthly, RPM: 60},
		Egress:    gateway.EgressPolicy{Mode: gateway.Denylist},
	}, gateway.Options{})
	if err != nil {
		b.Fatal(err)
	}
	b.Cleanup(func() { g.Close() })
	handler := g.Control()
	req := httptest.NewRequest(http.MethodGet, "/control/egress", nil)
	req.Header.Set("Authorization", "Bearer benchmark-token")
	for b.Loop() {
		resp := httptest.NewRecorder()
		handler.ServeHTTP(resp, req)
		if resp.Code != http.StatusOK {
			b.Fatal(resp.Code)
		}
	}
}
