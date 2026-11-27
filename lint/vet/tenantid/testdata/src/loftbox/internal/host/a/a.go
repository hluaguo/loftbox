package a

import "loftbox/internal/shared/tenant"

type Row struct {
	TenantID string // want "TenantID is a string"
	Tenant   tenant.ID
	UserIDs  []string // want "UserIDs is a string"
	Owner    *string // want "Owner is a string"
	Name     string
	Sub      string
}

func F(tenantID string, user tenant.ID) (userID string) { // want "tenantID is a string" "userID is a string"
	byTenant := map[tenant.ID]int{}
	tenants := map[string]int{} // want "tenants is a string"
	_, _, _ = byTenant, tenants, user
	return tenantID
}
