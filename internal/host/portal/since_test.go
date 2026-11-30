package portal_test

import (
	"encoding/json"
	"net/http"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"loftbox/internal/host/portal"
	"loftbox/internal/shared/tenant"
)

func TestAdminEventsSince(t *testing.T) {
	e := newEnv(t, 1)
	admin, user := e.browser(), e.browser()
	admin.enterWorkspace("alice")
	user.enterWorkspace("bob")
	e.running(user, "bob")
	bob := e.tenantID("bob")
	if resp, body := admin.post("/api/admin/tenants/" + string(bob) + "/suspend"); resp.StatusCode != http.StatusOK {
		t.Fatalf("suspend: %d %s", resp.StatusCode, body)
	}
	since := e.clock.Now().Add(30 * time.Minute)
	e.clock.Advance(time.Hour)
	if resp, body := admin.post("/api/admin/tenants/" + string(bob) + "/resume"); resp.StatusCode != http.StatusOK {
		t.Fatalf("resume: %d %s", resp.StatusCode, body)
	}
	resp, body := admin.get("http://loft.test/api/admin/events?since=" + strconv.FormatInt(since.Unix(), 10))
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("events since: %d %s", resp.StatusCode, body)
	}
	if strings.Contains(body, `"suspended"`) || !strings.Contains(body, `"resumed"`) {
		t.Fatalf("events since kept the wrong rows: %s", body)
	}
	if _, all := admin.get("http://loft.test/api/admin/events"); !strings.Contains(all, `"suspended"`) || !strings.Contains(all, `"resumed"`) {
		t.Fatalf("events without since: %s", all)
	}
	if resp, body := admin.get("http://loft.test/api/admin/events?limit=1"); resp.StatusCode != http.StatusOK || strings.Contains(body, `"suspended"`) || !strings.Contains(body, `"resumed"`) {
		t.Fatalf("latest event limit: %d %s", resp.StatusCode, body)
	}
	if resp, body := admin.get("http://loft.test/api/admin/events?limit=5001"); resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("event limit beyond maximum: %d %s", resp.StatusCode, body)
	}
	if resp, body := admin.get("http://loft.test/api/admin/events?since=abc"); resp.StatusCode != http.StatusBadRequest || !strings.Contains(body, "since must be unix seconds") {
		t.Fatalf("events since=abc: %d %s", resp.StatusCode, body)
	}
}

func TestAdminEgressAuditSince(t *testing.T) {
	e := newEnv(t, 1)
	admin := e.browser()
	admin.enterWorkspace("alice")
	now := e.clock.Now()
	line := func(ts time.Time, host string) string {
		raw, err := json.Marshal(map[string]any{
			"ts": ts, "tenant": "acme", "identity": "loft", "method": "CONNECT", "host": host, "port": 443, "action": "allow",
		})
		if err != nil {
			t.Fatal(err)
		}
		return string(raw)
	}
	content := line(now.Add(-2*time.Hour), "old.test") + "\n" + line(now.Add(-time.Hour), "new.test") + "\n"
	if err := os.WriteFile(e.cfg.EgressAudit, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	since := now.Add(-90 * time.Minute).Unix()
	resp, body := admin.get("http://loft.test/api/admin/egress-audit?since=" + strconv.FormatInt(since, 10))
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("audit since: %d %s", resp.StatusCode, body)
	}
	if strings.Contains(body, "old.test") || !strings.Contains(body, "new.test") {
		t.Fatalf("audit since kept the wrong rows: %s", body)
	}
	if _, all := admin.get("http://loft.test/api/admin/egress-audit"); !strings.Contains(all, "old.test") || !strings.Contains(all, "new.test") {
		t.Fatalf("audit without since: %s", all)
	}
	if resp, body := admin.get("http://loft.test/api/admin/egress-audit?since=abc"); resp.StatusCode != http.StatusBadRequest || !strings.Contains(body, "since must be unix seconds") {
		t.Fatalf("audit since=abc: %d %s", resp.StatusCode, body)
	}
}

func TestAdminActivityTenantFiltersBeforeLimit(t *testing.T) {
	e := newEnv(t, 2)
	admin, user := e.browser(), e.browser()
	admin.enterWorkspace("alice")
	user.enterWorkspace("bob")
	bob, alice := e.tenantID("bob"), e.tenantID("alice")
	if resp, body := admin.post("/api/admin/tenants/" + string(bob) + "/suspend"); resp.StatusCode != http.StatusOK {
		t.Fatalf("suspend: %d %s", resp.StatusCode, body)
	}
	start := e.clock.Now()
	e.clock.Advance(time.Minute)
	e.running(admin, "alice")
	if resp, body := admin.post("/api/admin/tenants/" + string(alice) + "/stop"); resp.StatusCode != http.StatusOK {
		t.Fatalf("stop: %d %s", resp.StatusCode, body)
	}
	query := "?tenant=" + string(bob) + "&since=" + strconv.FormatInt(start.Unix(), 10) + "&limit=1"
	resp, body := admin.get("http://loft.test/api/admin/events" + query)
	var events []portal.Event
	if err := json.Unmarshal([]byte(body), &events); err != nil || resp.StatusCode != http.StatusOK || len(events) != 1 || events[0].Tenant != bob || events[0].Kind != "suspended" {
		t.Errorf("filtered VM events: %d %s %v", resp.StatusCode, body, err)
	}
	line := func(ts time.Time, id tenant.ID, host string) string {
		raw, err := json.Marshal(map[string]any{"ts": ts, "tenant": id, "host": host})
		if err != nil {
			t.Fatal(err)
		}
		return string(raw) + "\n"
	}
	content := line(start.Add(-time.Minute), bob, "old.test") + line(start, bob, "bob.test") + line(e.clock.Now(), alice, "alice.test") + "invalid JSON\n"
	if err := os.WriteFile(e.cfg.EgressAudit, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	resp, body = admin.get("http://loft.test/api/admin/egress-audit" + query)
	if resp.StatusCode != http.StatusOK || !strings.Contains(body, "bob.test") || strings.Contains(body, "old.test") || strings.Contains(body, "alice.test") {
		t.Errorf("filtered egress audit: %d %s", resp.StatusCode, body)
	}
}
