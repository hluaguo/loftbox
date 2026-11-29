package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"strings"
)

const webPort = "5173"

type webApp struct {
	name string
	host string
	dir  string
	path string
}

var webApps = []webApp{
	{name: "workspace", host: "ws.loftbox.localhost", dir: "web/workspace", path: "/"},
	{name: "desktop", host: "ws.loftbox.localhost", dir: "web/desktop", path: "/desktop/"},
	{name: "portal", host: "portal.loftbox.localhost", dir: "web/portal", path: "/"},
	{name: "admin", host: "portal.loftbox.localhost", dir: "web/admin", path: "/admin/"},
}

func webAppFor(args []string) (webApp, error) {
	if len(args) != 1 {
		return webApp{}, errors.New("usage: loftdev web <workspace|portal|admin|desktop>")
	}
	name := strings.TrimPrefix(args[0], "web/")
	for _, app := range webApps {
		if app.name == name {
			return app, nil
		}
	}
	return webApp{}, fmt.Errorf("unknown app %q: choose workspace, portal, admin or desktop", args[0])
}

func (a webApp) url() string {
	return "http://" + net.JoinHostPort(a.host, webPort) + a.path
}

func (a webApp) banner() string {
	return fmt.Sprintf("== web %s\n   open %s\n", a.name, a.url())
}

func runWeb(ctx context.Context, e *env, args []string) error {
	return runWebWith(ctx, e, args, devHealthz)
}

func runWebWith(ctx context.Context, e *env, args []string, portal func(context.Context) error) error {
	app, err := webAppFor(args)
	if err != nil {
		return err
	}
	if err := e.needRoot(); err != nil {
		return err
	}
	if err := portal(ctx); err != nil {
		return fmt.Errorf("%s needs the dev host VM: %w; run loftdev up", app.name, err)
	}
	fmt.Fprint(e.stdout, app.banner())
	return pnpm(ctx, e, app.dir, "dev")
}
