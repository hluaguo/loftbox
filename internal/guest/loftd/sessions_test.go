package loftd_test

import (
	"archive/zip"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"loftbox/internal/shared/secret"
	"loftbox/internal/shared/sessionarchive"
)

func TestSessionControlRequiresHostCredentials(t *testing.T) {
	e := newEnv(t)
	for _, endpoint := range []struct{ method, path string }{
		{http.MethodGet, sessionarchive.ControlPath},
		{http.MethodPost, sessionarchive.ControlPath + "/backup"},
		{http.MethodPost, sessionarchive.ControlPath + "/task-1/cancel"},
	} {
		if resp, _ := e.req(t, endpoint.method, endpoint.path, "", true); resp.StatusCode != http.StatusForbidden {
			t.Fatalf("workspace credentials allowed session control %s: %d", endpoint.path, resp.StatusCode)
		}
	}
	headers := make(http.Header)
	sessionarchive.ControlKey(secret.New([]byte(e.key))).SetHeader(headers, sessionarchive.ControlHeader, "")
	resp, body := e.reqWith(t, http.MethodGet, sessionarchive.ControlPath, "", headers, true)
	var inv sessionarchive.Inventory
	if resp.StatusCode != http.StatusOK || json.Unmarshal([]byte(body), &inv) != nil || len(inv.Agents) != 1 {
		t.Fatalf("host inventory: %d %s", resp.StatusCode, body)
	}
	resp, body = e.reqWith(t, http.MethodPost, sessionarchive.ControlPath+"/backup", "", headers, true)
	z, err := zip.NewReader(strings.NewReader(body), int64(len(body)))
	if resp.StatusCode != http.StatusOK || err != nil || len(z.File) != 1 || z.File[0].Name != sessionarchive.ManifestName {
		t.Fatalf("host backup: %d %v", resp.StatusCode, err)
	}
	if resp, _ := e.reqWith(t, http.MethodPost, sessionarchive.ControlPath+"/task-1/cancel", "", headers, true); resp.StatusCode != http.StatusConflict {
		t.Fatalf("idle task cancellation: %d", resp.StatusCode)
	}
}
