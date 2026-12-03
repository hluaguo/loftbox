package egressproxy

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"loftbox/internal/shared/secret"
)

func BenchmarkPolicyDecision(b *testing.B) {
	for _, size := range []int{16, 1024, 4096} {
		b.Run(fmt.Sprintf("%d-rules", size), func(b *testing.B) {
			p := Policy{Mode: "allowlist"}
			for i := range size {
				p.Rules = append(p.Rules, Rule{Host: fmt.Sprintf("site-%d.example.com", i), Action: allow})
			}
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				_ = json.NewEncoder(w).Encode(p)
			}))
			defer srv.Close()
			source := NewGatewayPolicy(srv.URL, secret.New([]byte("benchmark")), srv.Client())
			if err := source.Refresh(b.Context()); err != nil {
				b.Fatal(err)
			}
			host := p.Rules[size/2].Host
			for b.Loop() {
				current, _ := source.Policy()
				if action, _ := current.decide(host, "guest", nil); action != allow {
					b.Fatal(action)
				}
			}
		})
	}
}
