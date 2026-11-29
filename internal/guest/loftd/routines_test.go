package loftd_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"loftbox/internal/guest/loftd"
	"loftbox/internal/shared/clock"
	"loftbox/internal/shared/confined"
	"loftbox/internal/shared/secret"
)

func TestRoutineRemindersPersist(t *testing.T) {
	root, err := confined.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	start := time.Date(2026, 3, 1, 14, 0, 0, 0, time.UTC)
	c := clock.NewFake(start.Add(time.Hour))
	handler := func() http.Handler {
		srv, err := loftd.New(loftd.Config{Tenant: alice, Key: secret.New([]byte("routine-test-key")), Clock: c, Routines: loftd.NewRoutineStore(root), Desktop: &loftd.Desktop{}})
		if err != nil {
			t.Fatal(err)
		}
		return srv.Handler()
	}
	h := handler()
	call := func(method, path, body string, auth bool, want int) []loftd.Routine {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		if auth {
			req.Header.Set("X-Loftbox-Tenant", string(alice))
			req.Header.Set("X-Loftbox-Key", "routine-test-key")
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("%s %s: got %d want %d (%s)", method, path, w.Code, want, w.Body.String())
		}
		if want != 200 {
			return nil
		}
		var rows []loftd.Routine
		if err := json.Unmarshal(w.Body.Bytes(), &rows); err != nil {
			t.Fatal(err)
		}
		return rows
	}
	call("GET", "/routines", "", false, 401)
	rows := call("POST", "/routines", `{"name":"Weekly review","instruction":"Review the sales file","cadence":"weekly","zone":"America/New_York","start":"2026-03-01T14:00:00Z"}`, true, 200)
	if len(rows) != 1 || rows[0].Next == nil || !rows[0].Next.Equal(start) {
		t.Fatalf("created %+v", rows)
	}
	path := "/routines/" + rows[0].ID
	h = handler()
	rows = call("GET", "/routines", "", true, 200)
	if len(rows) != 1 || rows[0].Instruction != "Review the sales file" {
		t.Fatalf("reopened %+v", rows)
	}
	call("PATCH", path, `{"action":"pause"}`, true, 200)
	call("PATCH", path, `{"action":"handled"}`, true, 409)
	call("PATCH", path, `{"action":"resume"}`, true, 200)
	rows = call("PATCH", path, `{"action":"handled"}`, true, 200)
	want := time.Date(2026, 3, 8, 13, 0, 0, 0, time.UTC)
	if rows[0].Next == nil || !rows[0].Next.Equal(want) || rows[0].LastHandled == nil {
		t.Fatalf("next reminder across DST %+v want %s", rows[0], want)
	}
	h = handler()
	rows = call("GET", "/routines", "", true, 200)
	if len(rows[0].History) != 1 || !rows[0].History[0].DueAt.Equal(start) {
		t.Fatalf("history %+v", rows)
	}
	call("PATCH", path, `{"action":"handled"}`, true, 409)
	rows = call("DELETE", path, "", true, 200)
	if len(rows) != 0 {
		t.Fatalf("deleted %+v", rows)
	}
}
