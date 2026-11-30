package portal_test

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"loftbox/internal/host/portal"
	"loftbox/internal/shared/addr"
	"loftbox/internal/shared/secret"
	"loftbox/internal/shared/sessionarchive"
	"loftbox/internal/shared/tenant"
)

type fakeSessionControl struct {
	t             *testing.T
	owner         tenant.ID
	task          sessionarchive.Session
	transcript    string
	invalid       bool
	includeNative []bool
	cancelled     string
	onBackup      func()
}

func (f *fakeSessionControl) Inventory(_ context.Context, _ addr.Slot, owner tenant.ID, key secret.Value) (sessionarchive.Inventory, error) {
	f.t.Helper()
	if owner != f.owner || key.IsZero() {
		return sessionarchive.Inventory{}, fmt.Errorf("wrong session control owner %s", owner)
	}
	return sessionarchive.Inventory{Sessions: []sessionarchive.Session{f.task}, Agents: []sessionarchive.Coverage{{Agent: "loft", State: "listed"}}}, nil
}

func (f *fakeSessionControl) Backup(_ context.Context, _ addr.Slot, owner tenant.ID, key secret.Value, native bool) (io.ReadCloser, error) {
	f.t.Helper()
	if owner != f.owner || key.IsZero() {
		return nil, fmt.Errorf("wrong backup owner %s", owner)
	}
	f.includeNative = append(f.includeNative, native)
	if f.onBackup != nil {
		f.onBackup()
	}
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	part, err := zw.Create(sessionarchive.EntryName(f.task.ID))
	if err != nil {
		return nil, err
	}
	if _, err := io.WriteString(part, f.transcript); err != nil {
		return nil, err
	}
	hash := sha256.Sum256([]byte(f.transcript))
	if f.invalid {
		hash[0] = ^hash[0]
	}
	manifest := sessionarchive.Manifest{Version: sessionarchive.Version, Tenant: owner, CapturedAt: time.Now(), Agents: []sessionarchive.Coverage{{Agent: "loft", State: "listed"}}, Sessions: []sessionarchive.Entry{{Session: f.task, Bytes: int64(len(f.transcript)), SHA256: hex.EncodeToString(hash[:])}}}
	part, err = zw.Create(sessionarchive.ManifestName)
	if err != nil {
		return nil, err
	}
	if err := json.NewEncoder(part).Encode(manifest); err != nil {
		return nil, err
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	return io.NopCloser(bytes.NewReader(buf.Bytes())), nil
}

func (f *fakeSessionControl) Cancel(_ context.Context, _ addr.Slot, owner tenant.ID, key secret.Value, id string) error {
	f.t.Helper()
	if owner != f.owner || key.IsZero() {
		return fmt.Errorf("wrong cancellation owner %s", owner)
	}
	f.cancelled = id
	return nil
}

func TestAdminSessionInventoryAndComplianceBackup(t *testing.T) {
	e := newEnv(t, 2)
	bob := e.tenantID("bob")
	fake := &fakeSessionControl{t: t, owner: bob, task: sessionarchive.Session{ID: "task-1", Agent: "loft", Created: e.clock.Now(), Updated: e.clock.Now(), Busy: true, History: sessionarchive.HistoryCaptured}, transcript: "{\"type\":\"update\",\"content\":\"private transcript\"}\n"}
	e.portal.Close()
	if err := e.srv.Close(); err != nil {
		t.Fatal(err)
	}
	e.sessionControl = fake
	e.start()
	admin, user := e.browser(), e.browser()
	admin.enterWorkspace("alice")
	user.enterWorkspace("bob")
	e.running(user, "bob")
	path := "/api/admin/agent-sessions/" + string(bob)
	if resp, _ := user.get("http://loft.test" + path); resp.StatusCode != http.StatusForbidden {
		t.Fatalf("non-admin read inventory: %d", resp.StatusCode)
	}
	if resp, _ := user.post(path + "/backup"); resp.StatusCode != http.StatusForbidden {
		t.Fatalf("non-admin requested backup: %d", resp.StatusCode)
	}
	if resp, body := admin.get("http://loft.test" + path); resp.StatusCode != http.StatusOK || !strings.Contains(body, `"id":"task-1"`) || strings.Contains(body, "private transcript") {
		t.Fatalf("inventory: %d %s", resp.StatusCode, body)
	}
	if resp, _ := admin.post(path + "/task-1/cancel"); resp.StatusCode != http.StatusNoContent || fake.cancelled != "task-1" {
		t.Fatalf("cancel: %d %s", resp.StatusCode, fake.cancelled)
	}
	resp, body := admin.post(path + "/backup")
	if resp.StatusCode != http.StatusOK || strings.Contains(body, "private transcript") {
		t.Fatalf("backup: %d %s", resp.StatusCode, body)
	}
	var backup portal.SessionBackup
	if err := json.Unmarshal([]byte(body), &backup); err != nil || backup.Manifest == nil || len(backup.Manifest.Sessions) != 1 {
		t.Fatalf("backup result: %s (%v)", body, err)
	}
	archiveDir := filepath.Join(e.stateDir, "tenants", string(bob), "session-backups")
	archivePath := filepath.Join(archiveDir, backup.ID+".zip")
	if info, err := os.Stat(archivePath); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("backup permissions: %v %v", info, err)
	}
	if info, err := os.Stat(archiveDir); err != nil || info.Mode().Perm() != 0o700 {
		t.Fatalf("backup directory permissions: %v %v", info, err)
	}
	if resp, _ := admin.post(path + "/backup"); resp.StatusCode != http.StatusOK {
		t.Fatalf("unchanged backup failed: %d", resp.StatusCode)
	}
	if entries, err := os.ReadDir(archiveDir); err != nil || len(entries) != 1 {
		t.Fatalf("unchanged capture duplicated archives: %v %v", entries, err)
	}
	fake.invalid = true
	if resp, _ := admin.post(path + "/backup"); resp.StatusCode != http.StatusBadGateway {
		t.Fatalf("invalid archive accepted: %d", resp.StatusCode)
	}
	fake.invalid = false
	if _, err := os.Stat(archivePath); err != nil {
		t.Fatalf("failed capture replaced the valid backup: %v", err)
	}
	linkPath := path + "/backup/" + backup.ID + "/download"
	if resp, _ := user.post(linkPath); resp.StatusCode != http.StatusForbidden {
		t.Fatalf("non-admin obtained download: %d", resp.StatusCode)
	}
	if resp, _ := admin.post("/api/admin/agent-sessions/" + string(e.tenantID("alice")) + "/backup/" + backup.ID + "/download"); resp.StatusCode != http.StatusNotFound {
		t.Fatalf("backup selected for a different tenant: %d", resp.StatusCode)
	}
	resp, body = admin.post(linkPath)
	var link struct {
		URL string `json:"url"`
	}
	if resp.StatusCode != http.StatusOK || json.Unmarshal([]byte(body), &link) != nil || !strings.HasPrefix(link.URL, "http://ws.loft.test/_loftbox/session-backup") {
		t.Fatalf("backup link: %d %s", resp.StatusCode, body)
	}
	if resp, _ := admin.get(strings.Replace(link.URL, "ws.loft.test", "loft.test", 1)); resp.StatusCode != http.StatusNotFound {
		t.Fatalf("backup served on admin origin: %d", resp.StatusCode)
	}
	resp, body = admin.get(link.URL)
	if resp.StatusCode != http.StatusOK || resp.Header.Get("Content-Type") != "application/zip" || !strings.HasPrefix(resp.Header.Get("Content-Disposition"), "attachment") {
		t.Fatalf("download: %d %v", resp.StatusCode, resp.Header)
	}
	zr, err := zip.NewReader(strings.NewReader(body), int64(len(body)))
	if err != nil || len(zr.File) != 2 {
		t.Fatalf("downloaded zip: %v", err)
	}
	if r, err := zr.File[0].Open(); err == nil {
		data, _ := io.ReadAll(r)
		_ = r.Close()
		if string(data) != fake.transcript {
			t.Fatalf("downloaded history %q", data)
		}
	} else {
		t.Fatal(err)
	}
	if resp, _ := admin.get(link.URL); resp.StatusCode != http.StatusForbidden {
		t.Fatalf("backup link reused: %d", resp.StatusCode)
	}
	if resp, _ := user.get("http://ws.loft.test" + sessionarchive.ControlPath); resp.StatusCode != http.StatusNotFound {
		t.Fatalf("guest control proxy accessible from workspace: %d", resp.StatusCode)
	}
	fake.task.Busy = false
	fake.transcript += "{\"type\":\"turn\",\"status\":\"finished\"}\n"
	e.clock.Advance(31 * time.Minute)
	fake.onBackup = func() { e.prober.set(bob, true, true) }
	e.srv.Sweep(t.Context())
	if e.vmState(user).State != portal.Running {
		t.Fatal("VM stopped after work started during backup")
	}
	fake.onBackup = nil
	e.prober.set(bob, true, false)
	e.srv.Sweep(t.Context())
	if len(fake.includeNative) < 4 || fake.includeNative[len(fake.includeNative)-1] || e.vmState(user).State != portal.Stopped {
		t.Fatalf("idle backup and stop: %+v %v", fake.includeNative, e.vmState(user))
	}
	if resp, body := admin.get("http://loft.test" + path); resp.StatusCode != http.StatusOK || strings.Contains(body, `"inventory"`) || !strings.Contains(body, backup.ID) {
		t.Fatalf("stopped inventory: %d %s", resp.StatusCode, body)
	}
	if entries, err := os.ReadDir(archiveDir); err != nil || len(entries) != 2 {
		t.Fatalf("distinct history not retained: %v %v", entries, err)
	}
	if resp, body := admin.get("http://loft.test/api/admin/events"); resp.StatusCode != http.StatusOK || !strings.Contains(body, "session-backup-download") || !strings.Contains(body, "session-cancel-requested") || !strings.Contains(body, "session-backup-failed") {
		t.Fatalf("session governance audit: %d %s", resp.StatusCode, body)
	}
	resp, body = admin.post(linkPath)
	if resp.StatusCode != http.StatusOK || json.Unmarshal([]byte(body), &link) != nil {
		t.Fatalf("second download link: %d %s", resp.StatusCode, body)
	}
	e.clock.Advance(61 * time.Second)
	if resp, _ := admin.get(link.URL); resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expired backup link worked: %d", resp.StatusCode)
	}
	resp, body = admin.post(linkPath)
	if resp.StatusCode != http.StatusOK || json.Unmarshal([]byte(body), &link) != nil {
		t.Fatalf("download link before logout: %d %s", resp.StatusCode, body)
	}
	admin.post("/logout")
	if resp, _ := admin.get(link.URL); resp.StatusCode != http.StatusForbidden {
		t.Fatalf("download link survived administrator sign-out: %d", resp.StatusCode)
	}
}
