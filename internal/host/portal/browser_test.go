//go:build browser

package portal_test

import (
	"fmt"
	"html"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"loftbox/internal/host/portal"
	"loftbox/internal/shared/browsertest"
	"loftbox/internal/shared/clock"
	"loftbox/internal/shared/sessionarchive"
)

func browserOrigin(srv *httptest.Server, host string) string {
	return "http://" + net.JoinHostPort(host, fmt.Sprint(srv.Listener.Addr().(*net.TCPAddr).Port))
}

func browserIDP(p *idp) {
	p.claims["carol"] = map[string]any{"sub": "carol-sub", "email": "carol@corp.test", "email_verified": true, "name": "Carol"}
	p.mux.HandleFunc("GET /authorize", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprintf(w, `<!doctype html><html lang="en"><title>Fixture identity provider</title><main><h1>Choose a test account</h1><form method="post" action="%s"><button name="account" value="alice">Alice</button><button name="account" value="bob">Bob</button><button name="account" value="carol">Carol</button><button name="account" value="mallory">Outsider</button></form></main></html>`, html.EscapeString(r.URL.RequestURI()))
	})
	p.mux.HandleFunc("POST /authorize", func(w http.ResponseWriter, r *http.Request) {
		account := r.FormValue("account")
		if _, ok := p.claims[account]; !ok {
			http.Error(w, "unknown fixture account", http.StatusBadRequest)
			return
		}
		callback, err := p.grantFor(p.srv.URL+r.URL.RequestURI(), account)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		http.Redirect(w, r, callback, http.StatusSeeOther)
	})
}

func browserWorkspace(handler http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/_loftbox/") {
			handler.ServeHTTP(w, r)
			return
		}
		auth := r.Clone(r.Context())
		auth.Header.Set("X-Loftbox-Auth-Request", "1")
		auth.Header.Set("X-Forwarded-Method", r.Method)
		auth.Header.Set("X-Forwarded-Uri", r.URL.RequestURI())
		auth.URL.Path = "/auth"
		result := httptest.NewRecorder()
		handler.ServeHTTP(result, auth)
		if result.Code != http.StatusOK {
			if location := result.Header().Get("Location"); location != "" {
				http.Redirect(w, r, location, result.Code)
			} else {
				w.WriteHeader(result.Code)
				_, _ = w.Write(result.Body.Bytes())
			}
			return
		}
		if r.URL.Path != "/" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprint(w, `<!doctype html><html lang="en"><title>Fixture workspace</title><main><h1>Workspace ready</h1><form method="post" action="/_loftbox/logout"><button>Sign out</button></form></main></html>`)
	})
}

func TestBrowserFixture(t *testing.T) {
	e := prepareEnv(t, 2)
	browserIDP(e.idp)
	for _, account := range []string{"alice", "bob", "carol"} {
		e.prober.set(e.tenantID(account), true, false)
	}
	web := t.TempDir()
	for _, app := range []string{"portal", "admin"} {
		if err := os.Symlink(browsertest.Dist(t, app), filepath.Join(web, app)); err != nil {
			t.Fatal(err)
		}
	}
	pub := httptest.NewUnstartedServer(nil)
	ws := httptest.NewUnstartedServer(nil)
	e.cfg.PublicURL = browserOrigin(pub, "portal.loftbox.localhost")
	e.cfg.WorkspaceURL = browserOrigin(ws, "ws.loftbox.localhost")
	control := &fakeSessionControl{
		t: t, owner: e.tenantID("alice"),
		task:       sessionarchive.Session{ID: "browser-task-1", Agent: "loft", Created: e.clock.Now(), Updated: e.clock.Now(), Busy: true, History: sessionarchive.HistoryCaptured},
		transcript: "{\"type\":\"update\",\"content\":\"Synthetic browser test transcript\"}\n",
	}
	srv, err := portal.New(t.Context(), e.cfg, portal.Deps{
		Units: e.units, Imager: fakeImager{}, Prober: e.prober, SessionControl: control,
		Memory: e.memory, Clock: clock.Real{}, Web: os.DirFS(web),
		HTTP: e.idp.client(), SlotGIDs: fakeSlotGIDs{gid: os.Getegid()}, PollEvery: 20 * time.Millisecond,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = srv.Close() })
	pub.Config.Handler = srv.Handler()
	ws.Config.Handler = browserWorkspace(srv.Handler())
	pub.Start()
	ws.Start()
	t.Cleanup(pub.Close)
	t.Cleanup(ws.Close)
	browsertest.Serve(t, browsertest.Fixture{URL: e.cfg.PublicURL, WorkspaceURL: e.cfg.WorkspaceURL, IDPURL: e.idp.srv.URL})
}
