package portal_test

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"loftbox/internal/shared/tenant"
)

func TestAdminTenantsDistinguishUnavailableGateway(t *testing.T) {
	e := newEnv(t, 1)
	admin := e.browser()
	admin.enterWorkspace("alice")
	e.gwControl.Close()
	resp, body := admin.get("http://loft.test/api/admin/tenants")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("tenants without gateway: %d %s", resp.StatusCode, body)
	}
	var rows []struct {
		ID        tenant.ID `json:"id"`
		KeyStatus string    `json:"keyStatus"`
		SpentUSD  *float64  `json:"spentUsd"`
		BudgetUSD *float64  `json:"budgetUsd"`
	}
	if err := json.Unmarshal([]byte(body), &rows); err != nil || len(rows) != 1 {
		t.Fatalf("tenants: %s %v", body, err)
	}
	if row := rows[0]; row.ID != e.tenantID("alice") || row.KeyStatus != "unavailable" || row.SpentUSD != nil || row.BudgetUSD != nil {
		t.Fatalf("expected unavailable spend and key status, got %s", body)
	}
}

func TestSuspendStopsWorkspaceWhenGatewayUnavailable(t *testing.T) {
	e := newEnv(t, 1)
	admin, user := e.browser(), e.browser()
	admin.enterWorkspace("alice")
	user.enterWorkspace("bob")
	e.running(user, "bob")
	e.gwControl.Close()
	if resp, body := admin.post("/api/admin/tenants/" + string(e.tenantID("bob")) + "/suspend"); resp.StatusCode != http.StatusInternalServerError {
		t.Fatalf("incomplete suspend: %d %s", resp.StatusCode, body)
	}
	if active, err := e.units.Active(t.Context(), "microvm@slot-0"); err != nil || active {
		t.Fatalf("workspace was not stopped: active=%v err=%v", active, err)
	}
	resp, body := admin.get("http://loft.test/api/admin/tenants")
	if resp.StatusCode != http.StatusOK || !strings.Contains(body, `"suspended":true`) {
		t.Fatalf("suspension status: %d %s", resp.StatusCode, body)
	}
}

func TestResumeKeepsSuspensionWhenGatewayUnavailable(t *testing.T) {
	e := newEnv(t, 1)
	admin, user := e.browser(), e.browser()
	admin.enterWorkspace("alice")
	user.enterWorkspace("bob")
	path := "/api/admin/tenants/" + string(e.tenantID("bob"))
	if resp, body := admin.post(path + "/suspend"); resp.StatusCode != http.StatusOK {
		t.Fatalf("suspend: %d %s", resp.StatusCode, body)
	}
	e.gwControl.Close()
	if resp, body := admin.post(path + "/resume"); resp.StatusCode != http.StatusInternalServerError {
		t.Fatalf("incomplete resume: %d %s", resp.StatusCode, body)
	}
	resp, body := admin.get("http://loft.test/api/admin/tenants")
	if resp.StatusCode != http.StatusOK || !strings.Contains(body, `"suspended":true`) {
		t.Fatalf("suspension should remain after failed resume: %d %s", resp.StatusCode, body)
	}
}
