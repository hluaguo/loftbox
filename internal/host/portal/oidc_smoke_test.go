package portal_test

import (
	"encoding/json"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"loftbox/gateway"
	"loftbox/internal/host/portal"
	"loftbox/internal/shared/httpx"
	"loftbox/internal/shared/secret"
	"loftbox/internal/shared/tenant"
)

func TestOIDCProviderRoundTrips(t *testing.T) {
	for _, preset := range []portal.Preset{portal.Google, portal.Microsoft, portal.Generic, portal.Dex} {
		t.Run(string(preset), func(t *testing.T) {
			e := newEnv(t, 1, func(pc *portal.ProviderConfig) {
				pc.Preset = preset
				switch preset {
				case portal.Google, portal.Dex:
					pc.Admins = []string{"alice@corp.test"}
				case portal.Microsoft:
					pc.Directory = "fixture-directory"
					pc.AllowDomains = nil
					pc.AllowGroups = []string{"loft-users"}
				case portal.Generic:
					pc.AllowDomains = nil
					pc.GroupsClaim = "memberOf"
					pc.AllowGroups = []string{"loft-users"}
					pc.AdminGroups = []string{"loft-admins"}
				}
			})
			switch preset {
			case portal.Google:
				maps.Copy(e.idp.claims["alice"], map[string]any{"hd": "corp.test"})
				maps.Copy(e.idp.claims["bob"], map[string]any{"hd": "corp.test"})
				maps.Copy(e.idp.claims["mallory"], map[string]any{"hd": "outside.test"})
			case portal.Microsoft:
				maps.Copy(e.idp.claims["alice"], map[string]any{"tid": "fixture-directory", "groups": []string{"loft-users"}, "roles": []string{"loftbox.admin"}})
				maps.Copy(e.idp.claims["bob"], map[string]any{"tid": "fixture-directory", "groups": []string{"loft-users"}})
				maps.Copy(e.idp.claims["mallory"], map[string]any{"tid": "fixture-directory", "groups": []string{"outside"}})
			case portal.Generic:
				maps.Copy(e.idp.claims["alice"], map[string]any{"memberOf": []string{"loft-users", "loft-admins"}})
				maps.Copy(e.idp.claims["bob"], map[string]any{"memberOf": []string{"loft-users"}})
				maps.Copy(e.idp.claims["mallory"], map[string]any{"memberOf": []string{"outside"}})
			}
			for _, account := range []struct {
				name string
				role portal.Role
			}{{"alice", portal.RoleAdmin}, {"bob", portal.RoleUser}} {
				b := e.browser()
				b.enterWorkspace(account.name)
				want := e.tenantID(account.name)
				resp, body := b.get("http://loft.test/api/me")
				var me struct {
					Tenant tenant.ID   `json:"tenant"`
					Role   portal.Role `json:"role"`
				}
				if err := json.Unmarshal([]byte(body), &me); err != nil {
					t.Fatal(err)
				}
				if resp.StatusCode != http.StatusOK || me.Tenant != want || me.Role != account.role {
					t.Fatalf("%s: status=%d tenant=%s role=%s, want %s/%s", account.name, resp.StatusCode, me.Tenant, me.Role, want, account.role)
				}
				if _, err := os.Stat(filepath.Join(e.stateDir, "tenants", string(want), "state.img")); err != nil {
					t.Fatalf("%s tenant provision: %v", account.name, err)
				}
				req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, e.gwControl.URL+"/control/keys/"+string(want), nil)
				if err != nil {
					t.Fatal(err)
				}
				secret.New([]byte("gw-admin-token")).SetHeader(req.Header, "Authorization", "Bearer ")
				keyResp, err := httpx.Client(5 * time.Second).Do(req)
				if err != nil {
					t.Fatal(err)
				}
				var key gateway.Key
				err = json.NewDecoder(keyResp.Body).Decode(&key)
				keyResp.Body.Close()
				if err != nil || keyResp.StatusCode != http.StatusOK || key.Tenant != want || key.Disabled || key.BudgetUSD != 5 {
					t.Fatalf("%s gateway key status=%d: %v", account.name, keyResp.StatusCode, err)
				}
			}
			resp, _ := e.browser().signIn("mallory")
			expectSignInError(t, resp, "refused")
			if _, err := os.Stat(filepath.Join(e.stateDir, "tenants", string(e.tenantID("mallory")))); !os.IsNotExist(err) {
				t.Fatalf("unadmitted account was provisioned: %v", err)
			}
		})
	}
}
