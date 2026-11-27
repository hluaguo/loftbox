package tenant_test

import (
	"encoding/json"
	"testing"

	"loftbox/internal/shared/tenant"
)

func TestDeriveIsStableAndScopedByIssuer(t *testing.T) {
	a := tenant.Derive("https://accounts.google.com", "1234")
	if a != tenant.Derive("https://accounts.google.com", "1234") {
		t.Fatal("derive is not deterministic")
	}
	if a == tenant.Derive("https://login.microsoftonline.com/x/v2.0", "1234") {
		t.Fatal("same sub under two issuers collided")
	}
	if a == tenant.Derive("https://accounts.google.com1", "234") {
		t.Fatal("issuer/sub boundary is ambiguous")
	}
	if _, err := tenant.Parse(string(a)); err != nil {
		t.Fatalf("derived id does not parse: %v", err)
	}
	if got := a.KeyName(); got != "loft-"+string(a) {
		t.Fatalf("key name %q", got)
	}
}

func TestDeriveKnownValue(t *testing.T) {
	if got := tenant.Derive("iss", "sub"); got != "t_phe7zarl2uxaqmot" {
		t.Fatalf("derive = %q", got)
	}
}

func TestParseRejects(t *testing.T) {
	for _, s := range []string{"", "t_", "t_ABCDEFGHIJKLMNOP", "t_abcdefghijklmno1", "x_abcdefghijklmnop", "t_abcdefghijklmnopq", "../t_abcdefghijklmnop"} {
		if _, err := tenant.Parse(s); err == nil {
			t.Errorf("Parse(%q) accepted", s)
		}
	}
}

func TestUnmarshalValidates(t *testing.T) {
	var v struct{ Tenant tenant.ID }
	if err := json.Unmarshal([]byte(`{"Tenant":"t_abcdefghijklmnop"}`), &v); err != nil || v.Tenant != "t_abcdefghijklmnop" {
		t.Fatalf("%v %q", err, v.Tenant)
	}
	if err := json.Unmarshal([]byte(`{"Tenant":"../etc"}`), &v); err == nil {
		t.Fatal("invalid tenant decoded")
	}
}
