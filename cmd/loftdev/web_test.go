package main

import (
	"bytes"
	"context"
	"errors"
	"strings"
	"testing"
)

func TestWebAppFor(t *testing.T) {
	for _, tc := range []struct {
		args []string
		want string
		err  string
	}{
		{[]string{"workspace"}, "web/workspace", ""},
		{[]string{"portal"}, "web/portal", ""},
		{[]string{"admin"}, "web/admin", ""},
		{[]string{"desktop"}, "web/desktop", ""},
		{[]string{"web/workspace"}, "web/workspace", ""},
		{[]string{"web/desktop"}, "web/desktop", ""},
		{nil, "", "usage: loftdev web"},
		{[]string{"workspace", "portal"}, "", "usage: loftdev web"},
		{[]string{"shared"}, "", `unknown app "shared"`},
		{[]string{"web/gateway"}, "", `unknown app "web/gateway"`},
	} {
		app, err := webAppFor(tc.args)
		if tc.err != "" {
			if err == nil || !strings.Contains(err.Error(), tc.err) {
				t.Fatalf("webAppFor(%q): err %v, want %q", tc.args, err, tc.err)
			}
			continue
		}
		if err != nil || app.dir != tc.want {
			t.Fatalf("webAppFor(%q): %q, %v, want %q", tc.args, app.dir, err, tc.want)
		}
	}
}

func TestWebURLUsesTheAppHostname(t *testing.T) {
	for _, tc := range []struct {
		app  string
		want string
	}{
		{"workspace", "http://ws.loftbox.localhost:5173/"},
		{"desktop", "http://ws.loftbox.localhost:5173/desktop/"},
		{"portal", "http://portal.loftbox.localhost:5173/"},
		{"admin", "http://portal.loftbox.localhost:5173/admin/"},
	} {
		app, err := webAppFor([]string{tc.app})
		if err != nil {
			t.Fatalf("%s: %v", tc.app, err)
		}
		if got := app.url(); got != tc.want {
			t.Fatalf("%s url = %q, want %q", tc.app, got, tc.want)
		}
		banner := app.banner()
		if !strings.Contains(banner, "== web "+tc.app+"\n") || !strings.Contains(banner, "open "+tc.want+"\n") {
			t.Fatalf("%s banner does not print the url: %q", tc.app, banner)
		}
	}
}

func TestWebRefusesWhenTheDevVMIsDown(t *testing.T) {
	refused := errors.New("portal: dial tcp 127.0.0.1:8080: connect: connection refused")
	for _, app := range []string{"workspace", "portal", "admin", "desktop"} {
		var out bytes.Buffer
		e := &env{root: t.TempDir(), stdout: &out, stderr: &out}
		probed := false
		err := runWebWith(t.Context(), e, []string{app}, func(context.Context) error {
			probed = true
			return refused
		})
		if !probed {
			t.Fatalf("%s: runWeb did not probe the dev VM", app)
		}
		if !errors.Is(err, refused) {
			t.Fatalf("%s: err %v, want the probe failure", app, err)
		}
		if got := err.Error(); !strings.Contains(got, "dev host VM") || !strings.Contains(got, "run loftdev up") {
			t.Fatalf("%s: refusal does not say what to do: %q", app, got)
		}
		if out.Len() != 0 {
			t.Fatalf("%s printed before refusing: %q", app, out.String())
		}
	}
}
