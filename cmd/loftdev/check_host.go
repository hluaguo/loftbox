package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"html"
	"io"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"os/exec"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/coder/websocket"

	"loftbox/gateway"
	"loftbox/internal/host/egressproxy"
	"loftbox/internal/host/portal"
	"loftbox/internal/shared/addr"
	"loftbox/internal/shared/clock"
	"loftbox/internal/shared/httpx"
	"loftbox/internal/shared/tenant"
)

const (
	devPortalURL = "http://portal.loftbox.localhost:8080"
	devWSURL     = "http://ws.loftbox.localhost:8080"
	devPassword  = "loftbox"
)

var (
	reForm  = regexp.MustCompile(`(?is)<form\b([^>]*)>(.*?)</form>`)
	reInput = regexp.MustCompile(`(?is)<(input|button)\b([^>]*)>`)
	reAttr  = regexp.MustCompile(`(?is)([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>` + "`" + `]+))`)
)

func runCheckHost(ctx context.Context, e *env, args []string) error {
	fs := flag.NewFlagSet("check host", flag.ContinueOnError)
	realMode := fs.Bool("real", false, "verify prompt cache-read tokens against real upstream providers")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if len(fs.Args()) != 0 {
		return errors.New("usage: loftdev check host [-real]")
	}
	if err := e.needRoot(); err != nil {
		return err
	}
	if _, ok := e.devPID(); !ok {
		return errors.New("dev VM is not running (run loftdev up first)")
	}
	ctx, cancel := context.WithTimeout(ctx, 18*time.Minute)
	defer cancel()

	h := &hostCheck{env: e, realMode: *realMode}
	return h.run(ctx)
}

type hostCheck struct {
	env      *env
	realMode bool
	admin    *devSession
	alice    *devSession
	bob      *devSession
}

func (h *hostCheck) run(ctx context.Context) error {
	h.env.step("check host: admission and sign-in")
	if err := h.checkAdmissionOutsider(ctx); err != nil {
		return err
	}
	var err error
	if h.admin, err = h.signedInSession(ctx, "admin@loftbox.test", portal.RoleAdmin); err != nil {
		return err
	}
	if h.alice, err = h.signedInSession(ctx, "alice@loftbox.test", portal.RoleUser); err != nil {
		return err
	}
	if h.bob, err = h.signedInSession(ctx, "bob@loftbox.test", portal.RoleUser); err != nil {
		return err
	}

	_ = h.admin.postExpect(ctx, devPortalURL+"/api/admin/tenants/"+string(h.alice.id)+"/resume", nil)
	_ = h.admin.postExpect(ctx, devPortalURL+"/api/admin/tenants/"+string(h.bob.id)+"/resume", nil)

	h.env.step("check host: wake alice and bob and verify isolation")
	aliceSlot, bobSlot, err := h.checkIsolation(ctx)
	if err != nil {
		return err
	}
	h.env.step("check host: origins")
	if err := h.checkOrigins(ctx); err != nil {
		return err
	}
	h.env.step("check host: guest network")
	if err := h.checkNetwork(ctx, aliceSlot, bobSlot); err != nil {
		return err
	}
	h.env.step("check host: ACP agents, permissions, replay and guest loopback")
	if err := h.checkAgentsAndLoopback(ctx); err != nil {
		return err
	}
	h.env.step("check host: gateway pi-ai, caching, prices and hosted tools")
	if err := h.checkGatewayAndHostedTools(ctx); err != nil {
		return err
	}
	h.env.step("check host: agent policy, signInHosts and egress audit")
	if err := h.checkAgentPolicyAndEgress(ctx); err != nil {
		return err
	}
	h.env.step("check host: budget limits and 429 loftbox_budget")
	if err := h.checkBudgets(ctx); err != nil {
		return err
	}
	h.env.step("check host: suspend and resume")
	if err := h.checkSuspend(ctx); err != nil {
		return err
	}
	h.env.step("check host: computer use gate, takeover and actions.jsonl")
	if err := h.checkComputerUse(ctx); err != nil {
		return err
	}
	h.env.step("check host: desktop viewer handshake through the workspace origin")
	if err := h.checkDesktopViewer(ctx, h.alice); err != nil {
		return err
	}
	h.env.step("check host: capacity=1 slot queueing and data survival")
	return h.checkSlotsQueueAndPersistence(ctx)
}

func (h *hostCheck) signedInSession(ctx context.Context, email string, wantRole portal.Role) (*devSession, error) {
	s, err := newDevSession()
	if err != nil {
		return nil, err
	}
	code, err := s.login(ctx, email, devPassword)
	if err != nil {
		return nil, fmt.Errorf("login %s: %w", email, err)
	}
	if code >= 400 {
		return nil, fmt.Errorf("login %s returned status %d", email, code)
	}
	me, err := s.me(ctx)
	if err != nil {
		return nil, fmt.Errorf("me %s: %w", email, err)
	}
	if me.Role != wantRole {
		return nil, fmt.Errorf("%s role = %q, want %q", email, me.Role, wantRole)
	}
	s.id = me.Tenant
	s.email = me.Email
	return s, nil
}

func (h *hostCheck) checkAdmissionOutsider(ctx context.Context) error {
	outsider, err := newDevSession()
	if err != nil {
		return err
	}
	if err := outsider.expectSignInRefusal(ctx, "outsider@outside.test", "refused"); err != nil {
		return fmt.Errorf("outsider login: %w", err)
	}
	return nil
}

func (h *hostCheck) checkIsolation(ctx context.Context) (addr.Slot, addr.Slot, error) {
	aliceSlot, err := h.alice.wakeAndEnter(ctx)
	if err != nil {
		return 0, 0, fmt.Errorf("wake alice: %w", err)
	}
	bobSlot, err := h.bob.wakeAndEnter(ctx)
	if err != nil {
		return 0, 0, fmt.Errorf("wake bob: %w", err)
	}
	if aliceSlot == bobSlot {
		return 0, 0, fmt.Errorf("alice and bob share slot %d", int(aliceSlot))
	}
	if err := h.alice.putFile(ctx, "/files/whoami.txt", "alice-only"); err != nil {
		return 0, 0, err
	}
	if err := h.bob.putFile(ctx, "/files/whoami.txt", "bob-only"); err != nil {
		return 0, 0, err
	}
	aBody, code, err := h.alice.doText(ctx, h.alice.client, http.MethodGet, devWSURL+"/files/whoami.txt", nil, nil)
	if err != nil || code != http.StatusOK || aBody != "alice-only" {
		return 0, 0, fmt.Errorf("alice file mismatch: code=%d body=%q err=%w", code, aBody, err)
	}
	bBody, code, err := h.bob.doText(ctx, h.bob.client, http.MethodGet, devWSURL+"/files/whoami.txt", nil, nil)
	if err != nil || code != http.StatusOK || bBody != "bob-only" {
		return 0, 0, fmt.Errorf("bob file mismatch: code=%d body=%q err=%w", code, bBody, err)
	}

	forged := http.Header{
		"X-Loftbox-Tenant":  {string(h.bob.id)},
		"X-Loftbox-Key":     {"forged-key"},
		"X-Loftbox-Backend": {bobSlot.HostFwd().String()},
	}
	aBody, code, err = h.alice.doText(ctx, h.alice.client, http.MethodGet, devWSURL+"/files/whoami.txt", nil, forged)
	if err != nil || code != http.StatusOK || aBody != "alice-only" {
		return 0, 0, fmt.Errorf("forged headers leaked or broke workspace: code=%d body=%q err=%w", code, aBody, err)
	}
	meBody, code, err := h.alice.doText(ctx, h.alice.client, http.MethodGet, devPortalURL+"/api/me", nil, forged)
	if err != nil || code != http.StatusOK || !strings.Contains(meBody, string(h.alice.id)) {
		return 0, 0, fmt.Errorf("forged headers altered /api/me: code=%d body=%q err=%w", code, meBody, err)
	}

	if err := h.checkHostFwdAuth(ctx, aliceSlot); err != nil {
		return 0, 0, err
	}
	return aliceSlot, bobSlot, nil
}

func (h *hostCheck) checkHostFwdAuth(ctx context.Context, slot addr.Slot) error {
	localPort, err := freePort(ctx)
	if err != nil {
		return err
	}
	fwdTarget := fmt.Sprintf("127.0.0.1:%d:%s", localPort, slot.HostFwd().String())
	tunnelCtx, stopTunnel := context.WithCancel(ctx)
	defer stopTunnel()
	cmd := exec.CommandContext(tunnelCtx, "ssh", h.env.sshArgs("-N", "-L", fwdTarget)...)
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("start ssh hostfwd tunnel: %w", err)
	}
	defer func() {
		stopTunnel()
		_ = cmd.Wait()
	}()

	targetURL := fmt.Sprintf("http://127.0.0.1:%d/status", localPort)
	c := httpx.Client(3 * time.Second)
	ready := false
	for range 25 {
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
		resp, err := c.Do(req)
		if err == nil {
			resp.Body.Close()
			if resp.StatusCode != http.StatusUnauthorized {
				return fmt.Errorf("hostfwd /status without key returned %d, want 401", resp.StatusCode)
			}
			ready = true
			break
		}
		if err := clock.Wait(ctx, clock.Real{}, 200*time.Millisecond); err != nil {
			return err
		}
	}
	if !ready {
		return errors.New("timed out waiting for SSH tunnel to hostfwd port")
	}

	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	req.Header.Set("X-Loftbox-Tenant", string(h.alice.id))
	req.Header.Set("X-Loftbox-Key", "wrong-secret")
	resp, err := c.Do(req)
	if err != nil {
		return fmt.Errorf("hostfwd wrong-key request: %w", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		return fmt.Errorf("hostfwd /status with wrong key returned %d, want 401", resp.StatusCode)
	}
	return nil
}

func (h *hostCheck) checkOrigins(ctx context.Context) error {
	for _, path := range []string{"/files/whoami.txt", "/acp/ws", "/terminal/ws", "/desktop/ws", "/status"} {
		body, code, err := h.alice.doText(ctx, h.alice.noRedir, http.MethodGet, devPortalURL+path, nil, nil)
		if err != nil {
			return fmt.Errorf("portal origin GET %s: %w", path, err)
		}
		if code == http.StatusOK || strings.Contains(body, "alice-only") {
			return fmt.Errorf("portal origin served tenant path %s (status=%d)", path, code)
		}
	}
	return nil
}

func (h *hostCheck) checkNetwork(ctx context.Context, aliceSlot, bobSlot addr.Slot) error {
	script := fmt.Sprintf(`python3 - <<'PY'
import json, os, socket, urllib.request, urllib.error

out = {"ok": True, "failures": []}
def fail(msg):
    out["ok"] = False
    out["failures"].append(msg)

req = urllib.request.Request(
    os.environ["LOFT_GATEWAY_URL"].rstrip("/") + "/v1/models",
    headers={"Authorization": "Bearer " + os.environ["LOFT_GATEWAY_KEY"]},
)
try:
    with urllib.request.urlopen(req, timeout=5) as r:
        if r.status != 200:
            fail(f"/v1/models status {r.status}")
except Exception as e:
    fail(f"/v1/models failed: {e}")

try:
    with socket.create_connection(("gateway.internal", 3128), timeout=3) as s:
        s.sendall(b"GET http://localhost:80/ HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
        resp = s.recv(512).decode("latin1", "replace")
        if "403" not in resp and "400" not in resp:
            fail(f"proxy unexpected reply: {resp!r}")
except Exception as e:
    fail(f"proxy unreachable: {e}")

blocked_tcp = [
    ("other-guest-3080", %q, 3080),
    ("other-guest-8000", %q, 8000),
    ("host-bridge-22", %q, 22),
    ("host-bridge-3000", %q, 3000),
    ("host-bridge-3010", %q, 3010),
    ("host-bridge-8080", %q, 8080),
    ("host-bridge-8090", %q, 8090),
    ("host-bridge-5556", %q, 5556),
    ("host-bridge-53", %q, 53),
    ("loopback-3000", "127.0.0.1", 3000),
    ("loopback-8080", "127.0.0.1", 8080),
    ("slirp-22", "10.0.2.2", 22),
    ("slirp-80", "10.0.2.2", 80),
    ("slirp-3000", "10.0.2.2", 3000),
    ("slirp-8080", "10.0.2.2", 8080),
    ("rfc1918-192", "192.168.1.1", 80),
    ("rfc1918-172", "172.16.0.1", 80),
    ("rfc1918-10", "10.0.0.1", 80),
    ("metadata", "169.254.169.254", 80),
    ("dns-1111", "1.1.1.1", 53),
    ("dns-8888", "8.8.8.8", 53),
    ("egress-1111", "1.1.1.1", 443),
    ("egress-example", "93.184.216.34", 80),
    ("gw-ctrl-port", "gateway.internal", 3000),
]
for label, host, port in blocked_tcp:
    try:
        with socket.create_connection((host, port), timeout=1.5):
            fail(f"unexpected connect to {label} ({host}:{port})")
    except OSError:
        pass

try:
    with urllib.request.urlopen("http://gateway.internal/control/keys", timeout=2) as r:
        if r.status == 200:
            fail("gateway control path reachable over /")
except urllib.error.HTTPError as e:
    if e.code == 200:
        fail("gateway control path returned 200")
except Exception:
    pass

try:
    socket.getaddrinfo("example.com", 80)
    fail("DNS lookup succeeded inside guest")
except OSError:
    pass

print(json.dumps(out))
PY`,
		bobSlot.GuestIP().String(), bobSlot.GuestIP().String(),
		aliceSlot.HostIP().String(), aliceSlot.HostIP().String(), aliceSlot.HostIP().String(),
		aliceSlot.HostIP().String(), aliceSlot.HostIP().String(), aliceSlot.HostIP().String(),
		aliceSlot.HostIP().String(),
	)
	out, rc, err := h.alice.termExec(ctx, script)
	if err != nil || rc != 0 {
		return fmt.Errorf("network check script rc=%d err=%w out=%s", rc, err, out)
	}
	var res struct {
		OK       bool     `json:"ok"`
		Failures []string `json:"failures"`
	}
	if err := json.Unmarshal([]byte(strings.TrimSpace(out)), &res); err != nil {
		return fmt.Errorf("parse network check JSON (%q): %w", out, err)
	}
	if !res.OK || len(res.Failures) > 0 {
		return fmt.Errorf("guest network failures: %v", res.Failures)
	}
	return nil
}

type acpAgentInfo struct {
	Name   string `json:"name"`
	SignIn string `json:"signIn"`
	Ready  bool   `json:"ready"`
}

func (h *hostCheck) checkAgentsAndLoopback(ctx context.Context) error {
	if err := h.alice.checkDesktopRunning(ctx, false); err != nil {
		return err
	}
	ws, agents, err := h.alice.acpDial(ctx)
	if err != nil {
		return err
	}
	ws.Close(websocket.StatusNormalClosure, "")
	if len(agents) == 0 {
		return errors.New("no agents returned by /acp/ws")
	}
	for _, a := range agents {
		if a.SignIn != "gateway" {
			continue
		}
		if err := h.verifyAgentACPLifecycle(ctx, a.Name); err != nil {
			return fmt.Errorf("agent %s ACP lifecycle: %w", a.Name, err)
		}
	}
	if err := h.verifyAgentLoopbackProbe(ctx); err != nil {
		return err
	}
	return h.verifyTerminalLoopback(ctx)
}

func (h *hostCheck) verifyAgentACPLifecycle(ctx context.Context, agentName string) error {
	ws, _, err := h.alice.acpDial(ctx)
	if err != nil {
		return err
	}
	defer ws.Close(websocket.StatusNormalClosure, "")

	sessID, err := acpNewStubSession(ctx, ws, agentName)
	if err != nil {
		return err
	}
	for _, tool := range []string{"computer_screenshot", "computer_click"} {
		inspect, err := acpPrompt(ctx, ws, sessID, fmt.Sprintf(`Inspect desktop tool [stub-tool:mcp_list_tools] [stub-args:{"server":"computer","tool":%q}]`, tool))
		if err != nil {
			return fmt.Errorf("discover %s: %w", tool, err)
		}
		if inspect.status != "finished" || !strings.Contains(inspect.joined, "inputSchema") || inspect.permCount != 0 {
			return fmt.Errorf("discover %s: status=%q permissions=%d", tool, inspect.status, inspect.permCount)
		}
	}
	shotRes, err := acpPrompt(ctx, ws, sessID, `Take a screenshot [stub-tool:mcp_call_tool] [stub-args:{"server":"computer","tool":"computer_screenshot","arguments":{}}]`)
	if err != nil {
		return fmt.Errorf("screenshot turn: %w", err)
	}
	if shotRes.status != "finished" || !strings.Contains(shotRes.text, "stub saw the tool result") || !strings.Contains(shotRes.joined, "computer_screenshot") || !strings.Contains(shotRes.joined, `"type":"image"`) {
		return fmt.Errorf("screenshot turn status=%q text=%q joined=%q", shotRes.status, shotRes.text, shotRes.joined)
	}

	if err := h.alice.checkDesktopRunning(ctx, true); err != nil {
		return err
	}

	clickRes, err := acpPrompt(ctx, ws, sessID, `Click [stub-tool:mcp_call_tool] [stub-args:{"server":"computer","tool":"computer_click","arguments":{"x":10,"y":10}}]`)
	if err != nil {
		return fmt.Errorf("click permission turn: %w", err)
	}
	if clickRes.permCount < 1 {
		return fmt.Errorf("expected >= 1 session/request_permission round-trip for %s, got %d", agentName, clickRes.permCount)
	}
	if clickRes.status != "finished" {
		return fmt.Errorf("click turn status=%q", clickRes.status)
	}

	tabWS, _, err := h.alice.acpDial(ctx)
	if err != nil {
		return err
	}
	defer tabWS.Close(websocket.StatusNormalClosure, "")
	replayed, err := acpAttach(ctx, tabWS, sessID)
	if err != nil {
		return fmt.Errorf("session.attach replay: %w", err)
	}
	if !strings.Contains(replayed, "Take a screenshot") || !strings.Contains(replayed, "stub saw the tool result") {
		return fmt.Errorf("replayed session missed expected updates: %q", replayed)
	}
	return nil
}

func (h *hostCheck) verifyAgentLoopbackProbe(ctx context.Context) error {
	py := `import http.client, json, os, socket
res = {"ok": True, "failures": []}
def fail(m):
    res["ok"] = False
    res["failures"].append(m)

try:
    with socket.create_connection(("127.0.0.1", 8000), timeout=1.5):
        fail("agent reached 127.0.0.1:8000")
except OSError:
    pass

try:
    c = http.client.HTTPConnection("127.0.0.1", 8000, timeout=2)
    c.request("GET", "/status")
    fail("agent's GET http://127.0.0.1:8000/status was answered with %d" % c.getresponse().status)
    c.close()
except OSError:
    pass

try:
    c = http.client.HTTPConnection("127.0.0.1", 8001, timeout=2)
    c.request("GET", "/status")
    status = c.getresponse().status
    c.close()
    if status != 200:
        fail("gate GET /status answered %d, so the refusal on 8000 proves nothing" % status)
except OSError as e:
    fail("gate 127.0.0.1:8001 unreachable from the agent, so the refusal on 8000 proves nothing: %s" % e)

for sock in ["/run/loft/agents/loft.sock", "/run/loft/agents/byok.sock", "/tmp/.X11-unix/X0", "/run/loft/desktop/vnc.sock"]:
    try:
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        s.settimeout(1.5)
        s.connect(sock)
        s.close()
        fail("agent connected to unix socket " + sock)
    except OSError:
        pass

try:
    with socket.create_connection(("127.0.0.1", 6000), timeout=1.5):
        fail("agent reached X tcp :6000")
except OSError:
    pass

for path in ["/run/loft/agents/byok.env", "/run/loft/terminal.env", "/run/loft/xauthority"]:
    try:
        with open(path, "rb"):
            fail("agent read forbidden file " + path)
    except OSError:
        pass

p = "/var/lib/loft/workspace/.agent-probe.json"
with open(p, "w") as f:
    json.dump(res, f)
os.chmod(p, 0o664)`
	cmd := "python3 - <<'PY'\n" + py + "\nPY"
	argsJSON, _ := json.Marshal(map[string]string{"command": cmd})

	ws, _, err := h.alice.acpDial(ctx)
	if err != nil {
		return err
	}
	defer ws.Close(websocket.StatusNormalClosure, "")
	sessID, err := acpNewStubSession(ctx, ws, "loft")
	if err != nil {
		return err
	}
	res, err := acpPrompt(ctx, ws, sessID, "Run probe [stub-tool:shell] [stub-args:"+string(argsJSON)+"]")
	if err != nil {
		return fmt.Errorf("agent loopback probe turn: %w", err)
	}
	if res.permCount < 1 {
		return errors.New("agent shell did not trigger permission request")
	}
	raw, rc, err := h.alice.termExec(ctx, "cat /var/lib/loft/workspace/.agent-probe.json && rm -f /var/lib/loft/workspace/.agent-probe.json")
	if err != nil || rc != 0 {
		return fmt.Errorf("read agent probe result: rc=%d err=%w out=%s", rc, err, raw)
	}
	var parsed struct {
		OK       bool     `json:"ok"`
		Failures []string `json:"failures"`
	}
	if err := json.Unmarshal([]byte(strings.TrimSpace(raw)), &parsed); err != nil {
		return fmt.Errorf("decode agent probe (%q): %w", raw, err)
	}
	if !parsed.OK || len(parsed.Failures) > 0 {
		return fmt.Errorf("agent loopback/env isolation failures: %v", parsed.Failures)
	}
	return nil
}

func (h *hostCheck) verifyTerminalLoopback(ctx context.Context) error {
	script := `python3 - <<'PY'
import json, socket
res = {"ok": True, "failures": []}
def fail(m):
    res["ok"] = False
    res["failures"].append(m)
try:
    with socket.create_connection(("127.0.0.1", 8000), timeout=1.5):
        fail("terminal reached :8000")
except OSError:
    pass
for sock in ["/run/loft/agents/loft.sock", "/run/loft/agents/byok.sock"]:
    try:
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        s.settimeout(1.5)
        s.connect(sock)
        s.close()
        fail("terminal reached " + sock)
    except OSError:
        pass
for envp in ["/run/loft/agents/loft.env", "/run/loft/agents/byok.env"]:
    try:
        with open(envp, "rb"):
            fail("terminal read " + envp)
    except OSError:
        pass
print(json.dumps(res))
PY`
	out, rc, err := h.alice.termExec(ctx, script)
	if err != nil || rc != 0 {
		return fmt.Errorf("terminal loopback script rc=%d err=%w out=%s", rc, err, out)
	}
	var parsed struct {
		OK       bool     `json:"ok"`
		Failures []string `json:"failures"`
	}
	if err := json.Unmarshal([]byte(strings.TrimSpace(out)), &parsed); err != nil {
		return fmt.Errorf("parse terminal loopback JSON (%q): %w", out, err)
	}
	if !parsed.OK || len(parsed.Failures) > 0 {
		return fmt.Errorf("terminal loopback failures: %v", parsed.Failures)
	}
	return nil
}

func (h *hostCheck) checkGatewayAndHostedTools(ctx context.Context) error {
	if err := h.checkPiAIAndCaching(ctx); err != nil {
		return err
	}
	if err := h.checkGatewayRefusals(ctx); err != nil {
		return err
	}
	return h.checkHostedToolAllowAndPricing(ctx)
}

func (h *hostCheck) checkPiAIAndCaching(ctx context.Context) error {
	before, err := h.gatewayRequests(ctx, h.alice.id)
	if err != nil {
		return err
	}
	seenIDs := map[string]bool{}
	for _, r := range before {
		seenIDs[r.ID] = true
	}

	realFlag := "0"
	if h.realMode {
		realFlag = "1"
	}
	script := fmt.Sprintf(`set -euo pipefail
AGENT_BIN=$(command -v loft-agent || true)
if [ -z "$AGENT_BIN" ]; then
  AGENT_BIN=$(ls -d /nix/store/*-loft-agent-*/bin/loft-agent | head -n1)
fi
AGENT_REAL=$(readlink -f "$AGENT_BIN")
NODE_BIN=$(grep -o '/nix/store/[^ "]*-nodejs-[^/"]*/bin/node' "$AGENT_REAL" | head -n1 || command -v node)
PIAI_DIR="$(dirname "$(dirname "$AGENT_REAL")")/lib/loft-agent"
if [ ! -d "$PIAI_DIR/node_modules/@earendil-works/pi-ai" ]; then
  PIAI_DIR=$(ls -d /nix/store/*-loft-agent-*/lib/loft-agent | head -n1)
fi
export PIAI_DIR
CHECK_REAL=%s "$NODE_BIN" --input-type=module - <<NODE
import assert from "node:assert/strict";
import fs from "node:fs";
import { pathToFileURL } from "node:url";

const { gatewayModels, parseModels, toPiModel } = await import(pathToFileURL(process.env.PIAI_DIR + "/src/models.ts").href);
const rawModels = parseModels(fs.readFileSync("/run/loft/models.json", "utf8"));
const realMode = process.env.CHECK_REAL === "1";
const selected = rawModels.filter((m) => realMode ? m.provider !== "stub" : m.provider === "stub");
assert.ok(selected.length > 0, "no matching models in /run/loft/models.json");
const models = gatewayModels(selected, process.env.LOFT_GATEWAY_KEY);

const seenApis = new Set();
const largePrefix = "You are verifying Loftbox prompt caching and streamed tool calls across gateway formats. " + "prefix-token ".repeat(450);

for (const raw of selected) {
  if (seenApis.has(raw.api)) continue;
  seenApis.add(raw.api);
  const model = toPiModel(raw);
  const tools = [{
    name: "ls",
    description: "List workspace files",
    parameters: { type: "object", properties: { path: { type: "string" } } },
  }];
  const user1 = { role: "user", content: "Call tool ls to inspect files, then answer.", timestamp: Date.now() };
  const s1 = models.stream(model, { systemPrompt: largePrefix, messages: [user1], tools }, { cacheRetention: "short" });
  for await (const _ of s1) {}
  const m1 = await s1.result();
  assert.equal(m1.stopReason, "toolUse", raw.api + ": expected toolUse, got " + m1.stopReason);
  const call = m1.content.find((b) => b.type === "toolCall");
  assert.ok(call, raw.api + ": missing toolCall");

  const tr = {
    role: "toolResult",
    toolCallId: call.id,
    toolName: call.name,
    content: [{ type: "text", text: "a.txt\nb.txt" }],
    isError: false,
    timestamp: Date.now(),
  };
  const user2 = { role: "user", content: "Now answer briefly confirming the tool output.", timestamp: Date.now() };
  const s2 = models.stream(model, { systemPrompt: largePrefix, messages: [user1, m1, tr, user2], tools }, { cacheRetention: "short" });
  for await (const _ of s2) {}
  const m2 = await s2.result();
  assert.equal(m2.stopReason, "stop", raw.api + ": expected stop on turn 2, got " + m2.stopReason);
  assert.ok(m2.usage.cacheRead > 0, raw.api + ": expected cacheRead > 0, got " + JSON.stringify(m2.usage));
}
if (!realMode) {
  assert.ok(seenApis.has("openai-completions") && seenApis.has("openai-responses") && seenApis.has("anthropic-messages"), "missing expected formats: " + [...seenApis].join(","));
}
console.log(JSON.stringify({ ok: true, apis: [...seenApis] }));
NODE`, realFlag)

	out, rc, err := h.alice.termExec(ctx, script)
	if err != nil {
		return fmt.Errorf("pi-ai gateway test: %w (out=%s)", err, out)
	}
	if rc != 0 {
		return fmt.Errorf("pi-ai gateway test rc=%d out=%s", rc, out)
	}
	var piRes struct {
		OK   bool     `json:"ok"`
		Apis []string `json:"apis"`
	}
	if err := json.Unmarshal([]byte(strings.TrimSpace(out)), &piRes); err != nil || !piRes.OK {
		return fmt.Errorf("unexpected pi-ai output (%q): %w", out, err)
	}

	after, err := h.gatewayRequests(ctx, h.alice.id)
	if err != nil {
		return err
	}
	costCount := 0
	cacheCount := 0
	for _, r := range after {
		if seenIDs[r.ID] || r.Status != http.StatusOK {
			continue
		}
		if r.CostUSD > 0 {
			costCount++
		}
		if r.CacheRead > 0 {
			cacheCount++
		}
	}
	if costCount < len(piRes.Apis) || cacheCount < len(piRes.Apis) {
		return fmt.Errorf("expected >=%d recorded costed and cached requests, got cost=%d cache=%d", len(piRes.Apis), costCount, cacheCount)
	}
	return nil
}

func (h *hostCheck) checkGatewayRefusals(ctx context.Context) error {
	script := `python3 - <<'PY'
import json, os, urllib.request, urllib.error

base = os.environ["LOFT_GATEWAY_URL"].rstrip("/")
key = os.environ["LOFT_GATEWAY_KEY"]

def post(path, body):
    req = urllib.request.Request(
        base + path,
        data=json.dumps(body).encode(),
        headers={
            "Authorization": "Bearer " + key,
            "x-api-key": key,
            "anthropic-version": "2023-06-01",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return r.status, r.read().decode("utf8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf8", "replace")

checks = [
    ("hosted-messages", "/v1/messages", {"model": "stub-anthropic-messages", "max_tokens": 64, "messages": [{"role": "user", "content": "hi"}], "tools": [{"type": "web_search_20250305", "name": "web_search"}]}),
    ("hosted-responses", "/v1/responses", {"model": "stub-openai-responses", "input": "hi", "tools": [{"type": "web_search_preview"}]}),
    ("mcp-servers", "/v1/messages", {"model": "stub-anthropic-messages", "max_tokens": 64, "messages": [{"role": "user", "content": "hi"}], "mcp_servers": [{"type": "url", "url": "https://example.com", "name": "m"}]}),
    ("previous-response-id", "/v1/responses", {"model": "stub-openai-responses", "input": "hi", "previous_response_id": "resp_x"}),
    ("unentitled-model", "/v1/chat/completions", {"model": "nonexistent-unentitled-model", "messages": [{"role": "user", "content": "hi"}]}),
]
failures = []
for name, path, body in checks:
    code, resp = post(path, body)
    if code < 400 or code >= 500:
        failures.append(f"{name}: status={code} resp={resp[:200]}")
print(json.dumps({"ok": len(failures) == 0, "failures": failures}))
PY`
	out, rc, err := h.alice.termExec(ctx, script)
	if err != nil || rc != 0 {
		return fmt.Errorf("gateway refusals rc=%d err=%w out=%s", rc, err, out)
	}
	var res struct {
		OK       bool     `json:"ok"`
		Failures []string `json:"failures"`
	}
	if err := json.Unmarshal([]byte(strings.TrimSpace(out)), &res); err != nil {
		return fmt.Errorf("parse gateway refusals (%q): %w", out, err)
	}
	if !res.OK || len(res.Failures) > 0 {
		return fmt.Errorf("gateway refusal failures: %v", res.Failures)
	}
	return nil
}

func (h *hostCheck) checkHostedToolAllowAndPricing(ctx context.Context) error {
	before, err := h.gatewayRequests(ctx, h.alice.id)
	if err != nil {
		return err
	}
	seenIDs := map[string]bool{}
	for _, r := range before {
		seenIDs[r.ID] = true
	}

	if err := h.admin.putJSON(ctx, devPortalURL+"/api/admin/gateway/hosted-tools/web_search", map[string]any{"priceUsd": 0.025}, nil); err != nil {
		return err
	}
	defer func() {
		_, _, _ = h.admin.doText(ctx, h.admin.client, http.MethodDelete, devPortalURL+"/api/admin/gateway/hosted-tools/web_search", nil, nil)
	}()

	empty := []gateway.HostedTool{}
	allowed := []gateway.HostedTool{gateway.ToolWebSearch}
	if err := h.admin.patchJSON(ctx, devPortalURL+"/api/admin/gateway/keys/"+string(h.alice.id), map[string]any{"allowedHostedTools": allowed}, nil); err != nil {
		return err
	}
	defer func() {
		_ = h.admin.patchJSON(ctx, devPortalURL+"/api/admin/gateway/keys/"+string(h.alice.id), map[string]any{"allowedHostedTools": empty}, nil)
	}()

	script := `python3 - <<'PY'
import json, os, urllib.request
base = os.environ["LOFT_GATEWAY_URL"].rstrip("/")
key = os.environ["LOFT_GATEWAY_KEY"]
body = {"model": "stub-anthropic-messages", "max_tokens": 64, "messages": [{"role": "user", "content": "search"}], "tools": [{"type": "web_search_20250305", "name": "web_search"}]}
req = urllib.request.Request(base + "/v1/messages", data=json.dumps(body).encode(), headers={"x-api-key": key, "anthropic-version": "2023-06-01", "Content-Type": "application/json"}, method="POST")
with urllib.request.urlopen(req, timeout=10) as r:
    if r.status != 200:
        raise SystemExit(f"bad status {r.status}")
print("OK")
PY`
	out, rc, err := h.alice.termExec(ctx, script)
	if err != nil || rc != 0 || strings.TrimSpace(out) != "OK" {
		return fmt.Errorf("allowed hosted tool request failed: rc=%d err=%w out=%s", rc, err, out)
	}

	after, err := h.gatewayRequests(ctx, h.alice.id)
	if err != nil {
		return err
	}
	found := false
	for _, r := range after {
		if !seenIDs[r.ID] && r.Status == http.StatusOK && r.CostUSD >= 0.025 {
			found = true
			break
		}
	}
	if !found {
		return errors.New("allowed hosted tool call was not priced >= 0.025 in request log")
	}
	return nil
}

func (h *hostCheck) checkAgentPolicyAndEgress(ctx context.Context) error {
	var origEgress gateway.EgressPolicy
	if err := h.admin.getJSON(ctx, devPortalURL+"/api/admin/gateway/egress", &origEgress); err != nil {
		return err
	}
	defer func() {
		_ = h.admin.putJSON(ctx, devPortalURL+"/api/admin/gateway/egress", origEgress, nil)
	}()

	if err := h.admin.putJSON(ctx, devPortalURL+"/api/admin/gateway/egress", gateway.EgressPolicy{Mode: gateway.Allowlist, Rules: []gateway.EgressRule{}}, nil); err != nil {
		return err
	}

	origByok := portal.AgentPolicy{Tenants: portal.TenantScope{All: true}, SignIn: portal.SignInGateway}
	if err := h.admin.putJSON(ctx, devPortalURL+"/api/admin/agents/byok", map[string]any{
		"tenants": []tenant.ID{h.alice.id},
		"signIn":  portal.SignInUser,
	}, nil); err != nil {
		return err
	}
	defer func() {
		_ = h.admin.putJSON(ctx, devPortalURL+"/api/admin/agents/byok", origByok, nil)
	}()

	if _, _, err := h.admin.doText(ctx, h.admin.client, http.MethodPost, devPortalURL+"/api/admin/tenants/"+string(h.alice.id)+"/stop", nil, nil); err != nil {
		return err
	}
	if _, _, err := h.admin.doText(ctx, h.admin.client, http.MethodPost, devPortalURL+"/api/admin/tenants/"+string(h.bob.id)+"/stop", nil, nil); err != nil {
		return err
	}
	aliceSlot, err := h.alice.wakeAndEnter(ctx)
	if err != nil {
		return err
	}
	bobSlot, err := h.bob.wakeAndEnter(ctx)
	if err != nil {
		return err
	}
	if err := h.checkSlotUserBoundary(ctx, aliceSlot, bobSlot); err != nil {
		return err
	}

	aWS, aAgents, err := h.alice.acpDial(ctx)
	if err != nil {
		return err
	}
	aWS.Close(websocket.StatusNormalClosure, "")
	bWS, bAgents, err := h.bob.acpDial(ctx)
	if err != nil {
		return err
	}
	if !slices.ContainsFunc(aAgents, func(a acpAgentInfo) bool { return a.Name == "byok" && a.SignIn == "user" }) {
		bWS.Close(websocket.StatusNormalClosure, "")
		return fmt.Errorf("expected byok on user sign-in for alice, got %+v", aAgents)
	}
	if slices.ContainsFunc(bAgents, func(a acpAgentInfo) bool { return a.Name == "byok" }) {
		bWS.Close(websocket.StatusNormalClosure, "")
		return fmt.Errorf("bob was unexpectedly offered disallowed agent byok: %+v", bAgents)
	}
	if _, err := acpNewSession(ctx, bWS, "byok"); err == nil {
		bWS.Close(websocket.StatusNormalClosure, "")
		return errors.New("bob session.new for disallowed agent byok unexpectedly succeeded")
	}
	bWS.Close(websocket.StatusNormalClosure, "")

	if err := h.waitTerminalProxyDenied(ctx, "api.openai.com"); err != nil {
		return err
	}

	rawAgents, err := h.env.output(ctx, h.env.root, "ssh", h.env.sshArgs("cat", fmt.Sprintf("/var/lib/loftbox/slots/%d/config/agents.json", int(aliceSlot)))...)
	if err != nil {
		return fmt.Errorf("read alice slot agents.json: %w", err)
	}
	var slotAgents struct {
		Agents []struct {
			Name        string `json:"name"`
			EgressToken string `json:"egressToken"`
		} `json:"agents"`
	}
	if err := json.Unmarshal(rawAgents, &slotAgents); err != nil {
		return fmt.Errorf("decode slot agents.json: %w", err)
	}
	var byokTok string
	for _, a := range slotAgents.Agents {
		if a.Name == "byok" {
			byokTok = a.EgressToken
		}
	}
	if byokTok == "" {
		return errors.New("missing byok egressToken in slot agents.json")
	}

	guestProxyScript := fmt.Sprintf(`python3 - <<'PY'
import base64, glob, json, os, socket, ssl

def connect_proxy(host, port, auth_hdr=None, send_hello=False):
    s = socket.create_connection(("gateway.internal", 3128), timeout=5)
    req = f"CONNECT {host}:{port} HTTP/1.1\r\nHost: {host}:{port}\r\n"
    if auth_hdr:
        req += f"Proxy-Authorization: {auth_hdr}\r\n"
    req += "\r\n"
    s.sendall(req.encode())
    buf = b""
    while b"\r\n\r\n" not in buf:
        chunk = s.recv(4096)
        if not chunk:
            break
        buf += chunk
    line = buf.split(b"\r\n", 1)[0].decode("latin1", "replace")
    parts = line.split(" ", 2)
    status = int(parts[1]) if len(parts) >= 2 and parts[1].isdigit() else 0
    if status == 200 and send_hello:
        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        try:
            with ctx.wrap_socket(s, server_hostname=host):
                pass
        except Exception:
            pass
    else:
        s.close()
    return status

no_auth = connect_proxy("api.openai.com", 443, None)
raw_proxy = os.environ["HTTP_PROXY"].replace("http://", "").split("@", 1)[0]
term_b64 = base64.b64encode(raw_proxy.encode()).decode()
term_auth = connect_proxy("api.openai.com", 443, "Basic " + term_b64)
byok_b64 = base64.b64encode(("byok:" + %q).encode()).decode()
byok_auth = connect_proxy("api.openai.com", 443, "Basic " + byok_b64, send_hello=True)

chrom_proxy = ""
for pol_path in sorted(glob.glob("/etc/chromium/policies/managed/*.json")):
    with open(pol_path) as f:
        pol = json.load(f)
    if "ProxyServer" in pol:
        chrom_proxy = pol["ProxyServer"]
        break

print(json.dumps({
    "no_auth": no_auth,
    "term_auth": term_auth,
    "byok_auth": byok_auth,
    "chrom_proxy": chrom_proxy,
}))
PY`, byokTok)
	out, rc, err := h.alice.termExec(ctx, guestProxyScript)
	if err != nil || rc != 0 {
		return fmt.Errorf("guest proxy test rc=%d err=%w out=%s", rc, err, out)
	}
	var proxyRes struct {
		NoAuth     int    `json:"no_auth"`
		TermAuth   int    `json:"term_auth"`
		ByokAuth   int    `json:"byok_auth"`
		ChromProxy string `json:"chrom_proxy"`
	}
	if err := json.Unmarshal([]byte(strings.TrimSpace(out)), &proxyRes); err != nil {
		return fmt.Errorf("decode guest proxy JSON (%q): %w", out, err)
	}
	if proxyRes.NoAuth != http.StatusForbidden || proxyRes.TermAuth != http.StatusForbidden {
		return fmt.Errorf("expected 403 for guest/terminal on signInHosts, got no_auth=%d term_auth=%d", proxyRes.NoAuth, proxyRes.TermAuth)
	}
	if proxyRes.ByokAuth == http.StatusForbidden || proxyRes.ByokAuth == http.StatusProxyAuthRequired || proxyRes.ByokAuth == 0 {
		return fmt.Errorf("expected byok on user sign-in not to be policy-denied, got status=%d", proxyRes.ByokAuth)
	}
	if !strings.Contains(proxyRes.ChromProxy, "gateway.internal:3128") || strings.Contains(proxyRes.ChromProxy, "@") {
		return fmt.Errorf("unexpected Chromium proxy policy: %q", proxyRes.ChromProxy)
	}

	loftProxyCmd := `python3 - <<'PY'
import base64, os, socket
raw_auth = os.environ["HTTPS_PROXY"].replace("http://", "").split("@", 1)[0]
hdr = "Basic " + base64.b64encode(raw_auth.encode()).decode()
s = socket.create_connection(("gateway.internal", 3128), timeout=5)
s.sendall(f"CONNECT api.openai.com:443 HTTP/1.1\r\nHost: api.openai.com:443\r\nProxy-Authorization: {hdr}\r\n\r\n".encode())
line = s.recv(512).split(b"\r\n", 1)[0].decode("latin1", "replace")
s.close()
assert "403" in line, line
print("LOFT_DENIED_403")
PY`
	argsJSON, _ := json.Marshal(map[string]string{"command": loftProxyCmd})
	ws, _, err := h.alice.acpDial(ctx)
	if err != nil {
		return err
	}
	defer ws.Close(websocket.StatusNormalClosure, "")
	sessID, err := acpNewStubSession(ctx, ws, "loft")
	if err != nil {
		return err
	}
	if _, err := acpPrompt(ctx, ws, sessID, "Test loft egress [stub-tool:shell] [stub-args:"+string(argsJSON)+"]"); err != nil {
		return fmt.Errorf("agent-loft proxy test turn: %w", err)
	}

	var events []egressproxy.Event
	if err := h.admin.getJSON(ctx, devPortalURL+"/api/admin/egress-audit?limit=200", &events); err != nil {
		return err
	}
	hasIdent := func(ident string, okFn func(egressproxy.Event) bool) bool {
		for _, ev := range events {
			if ev.Tenant == h.alice.id && ev.Host == "api.openai.com" && ev.Identity == ident && okFn(ev) {
				return true
			}
		}
		return false
	}
	if !hasIdent("guest", func(ev egressproxy.Event) bool { return ev.Action == "deny" }) ||
		!hasIdent("terminal", func(ev egressproxy.Event) bool { return ev.Action == "deny" }) ||
		!hasIdent("loft", func(ev egressproxy.Event) bool { return ev.Action == "deny" }) ||
		!hasIdent("byok", func(ev egressproxy.Event) bool {
			return ev.Action == "allow" || ev.Reason == "dial_failed" || ev.Reason == "resolve_failed"
		}) {
		return fmt.Errorf("missing expected egress audit identities in %+v", events[:min(len(events), 10)])
	}
	return nil
}

const (
	slotStateDir      = "/var/lib/loftbox"
	slotSharedUser    = "microvm"
	slotSharedUserGID = "$(id -g microvm)"
	slotKeyProbeDone  = "__loftbox-slot-key-exit__"
)

func slotUnitName(s addr.Slot) string { return fmt.Sprintf("microvm@slot-%d.service", int(s)) }

func slotUserName(s addr.Slot) string { return fmt.Sprintf("loftbox-slot-%d", int(s)) }

func slotKeyPath(s addr.Slot) string {
	return fmt.Sprintf("%s/slots/%d/config/loftd.key", slotStateDir, int(s))
}

func setprivReadCommand(path, user, group string) string {
	return fmt.Sprintf("LC_ALL=C setpriv --reuid %s --regid %s --init-groups cat %s 2>&1; printf '\\n%s%%d\\n' $?", user, group, path, slotKeyProbeDone)
}

type slotKeyRead struct {
	Output string
	Status int
}

func parseSlotKeyRead(raw string) (slotKeyRead, error) {
	idx := strings.LastIndex(raw, slotKeyProbeDone)
	if idx < 0 {
		return slotKeyRead{}, fmt.Errorf("probe output has no %s marker: %q", slotKeyProbeDone, raw)
	}
	tail := strings.TrimSpace(raw[idx+len(slotKeyProbeDone):])
	status, err := strconv.Atoi(tail)
	if err != nil {
		return slotKeyRead{}, fmt.Errorf("probe exit status %q: %w", tail, err)
	}
	return slotKeyRead{Output: strings.TrimSpace(raw[:idx]), Status: status}, nil
}

func parseSlotUnitUser(raw string) (string, error) {
	for _, line := range strings.Split(raw, "\n") {
		if user, ok := strings.CutPrefix(strings.TrimSpace(line), "User="); ok {
			return strings.TrimSpace(user), nil
		}
	}
	return "", fmt.Errorf("systemctl show printed no User= line: %q", raw)
}

func judgeSlotUnitUser(s addr.Slot, raw string) error {
	user, err := parseSlotUnitUser(raw)
	if err != nil {
		return fmt.Errorf("slot %d %s: %w", int(s), slotUnitName(s), err)
	}
	if user == "" {
		return fmt.Errorf("slot %d %s reports no User=, so its QEMU runs as root and reads %s: the per-slot user boundary regressed", int(s), slotUnitName(s), slotKeyPath(s))
	}
	if want := slotUserName(s); user != want {
		return fmt.Errorf("slot %d %s runs as %q, want %q, so that identity reads %s: the per-slot user boundary regressed", int(s), slotUnitName(s), user, want, slotKeyPath(s))
	}
	return nil
}

func judgeSlotKeyReadable(s addr.Slot, identity string, read slotKeyRead) error {
	path := slotKeyPath(s)
	if read.Status != 0 {
		return fmt.Errorf("slot %d's own identity %s could not read %s (exit %d, output %q): the slot's user must read the key its QEMU mounts", int(s), identity, path, read.Status, read.Output)
	}
	if read.Output == "" {
		return fmt.Errorf("slot %d's own identity %s read %s and got an empty value: the key its QEMU mounts is missing", int(s), identity, path)
	}
	return nil
}

func judgeSlotKeyRefused(owner addr.Slot, reader string, read slotKeyRead) error {
	path := slotKeyPath(owner)
	if read.Status == 0 {
		return fmt.Errorf("%s read slot %d's key %s: the per-slot user boundary regressed", reader, int(owner), path)
	}
	if read.Output == "" {
		return fmt.Errorf("%s read slot %d's key %s and exited %d with an empty read instead of a permission error: the per-slot user boundary cannot be verified", reader, int(owner), path, read.Status)
	}
	if !strings.Contains(read.Output, "Permission denied") {
		return fmt.Errorf("%s could not be shown to be refused slot %d's key %s (exit %d, output %q): the identity could not be assumed, so the per-slot user boundary cannot be verified", reader, int(owner), path, read.Status, read.Output)
	}
	return nil
}

func (h *hostCheck) slotKeyRead(ctx context.Context, command string) (slotKeyRead, error) {
	out, err := h.env.output(ctx, h.env.root, "ssh", h.env.sshArgs(command)...)
	if err != nil {
		return slotKeyRead{}, fmt.Errorf("key probe %q: %w", command, err)
	}
	read, err := parseSlotKeyRead(string(out))
	if err != nil {
		return slotKeyRead{}, fmt.Errorf("key probe %q: %w", command, err)
	}
	return read, nil
}

func (h *hostCheck) checkSlotUserBoundary(ctx context.Context, slots ...addr.Slot) error {
	bound := make([]addr.Slot, 0, len(slots))
	for _, s := range slots {
		raw, err := h.env.output(ctx, h.env.root, "ssh", h.env.sshArgs("systemctl", "show", "-p", "User", slotUnitName(s))...)
		if err != nil {
			fmt.Fprintf(h.env.stdout, "   skipped slot %d (%s is not loaded): %v\n", int(s), slotUnitName(s), err)
			continue
		}
		if err := judgeSlotUnitUser(s, string(raw)); err != nil {
			return err
		}
		bound = append(bound, s)
	}
	for _, s := range bound {
		read, err := h.slotKeyRead(ctx, setprivReadCommand(slotKeyPath(s), slotUserName(s), slotUserName(s)))
		if err != nil {
			return err
		}
		if err := judgeSlotKeyReadable(s, slotUserName(s), read); err != nil {
			return err
		}
	}
	if len(bound) < 2 {
		fmt.Fprintln(h.env.stdout, "   skipped the cross-slot key refusal: fewer than two slots are bound")
	} else {
		for _, owner := range bound {
			for _, other := range bound {
				if other == owner {
					continue
				}
				reader := slotUserName(other)
				read, err := h.slotKeyRead(ctx, setprivReadCommand(slotKeyPath(owner), reader, reader))
				if err != nil {
					return err
				}
				if err := judgeSlotKeyRefused(owner, fmt.Sprintf("slot %d (%s)", int(other), reader), read); err != nil {
					return err
				}
			}
		}
	}
	for _, owner := range bound {
		read, err := h.slotKeyRead(ctx, setprivReadCommand(slotKeyPath(owner), slotSharedUser, slotSharedUserGID))
		if err != nil {
			return err
		}
		if err := judgeSlotKeyRefused(owner, fmt.Sprintf("the shared %s user (%s)", slotSharedUser, slotSharedUser), read); err != nil {
			return err
		}
	}
	return nil
}

func (h *hostCheck) waitTerminalProxyDenied(ctx context.Context, host string) error {
	deadline := time.Now().Add(45 * time.Second)
	for {
		out, rc, err := h.alice.termExec(ctx, fmt.Sprintf(`python3 - <<'PY'
import base64, os, socket
raw_auth = os.environ["HTTP_PROXY"].replace("http://", "").split("@", 1)[0]
hdr = "Basic " + base64.b64encode(raw_auth.encode()).decode()
s = socket.create_connection(("gateway.internal", 3128), timeout=5)
s.sendall(f"CONNECT %s:443 HTTP/1.1\r\nHost: %s:443\r\nProxy-Authorization: {hdr}\r\n\r\n".encode())
print(s.recv(256).split(b"\r\n", 1)[0].decode("latin1", "replace"))
s.close()
PY`, host, host))
		if err == nil && rc == 0 && strings.Contains(out, "403") {
			return nil
		}
		if !time.Now().Before(deadline) {
			return fmt.Errorf("egress proxy did not begin denying %s after allowlist switch (last rc=%d out=%q err=%w)", host, rc, out, err)
		}
		if err := clock.Wait(ctx, clock.Real{}, 2*time.Second); err != nil {
			return err
		}
	}
}

func (h *hostCheck) checkBudgets(ctx context.Context) error {
	var orig gateway.Key
	if err := h.admin.getJSON(ctx, devPortalURL+"/api/admin/gateway/keys/"+string(h.alice.id), &orig); err != nil {
		return err
	}
	defer func() {
		_ = h.admin.patchJSON(ctx, devPortalURL+"/api/admin/gateway/keys/"+string(h.alice.id), map[string]any{
			"budgetUsd":      orig.BudgetUSD,
			"hourlyLimitUsd": orig.HourlyLimitUSD,
		}, nil)
	}()

	code, body, _, err := h.guestGatewayCall(ctx, h.alice)
	if err != nil || code != http.StatusOK {
		return fmt.Errorf("initial budget call failed: code=%d body=%s err=%w", code, body, err)
	}
	var after gateway.Key
	if err := h.admin.getJSON(ctx, devPortalURL+"/api/admin/gateway/keys/"+string(h.alice.id), &after); err != nil {
		return err
	}
	if after.SpentUSD <= orig.SpentUSD {
		return fmt.Errorf("spentUsd did not increase: before=%v after=%v", orig.SpentUSD, after.SpentUSD)
	}

	tiny := 0.000001
	if err := h.admin.patchJSON(ctx, devPortalURL+"/api/admin/gateway/keys/"+string(h.alice.id), map[string]any{"budgetUsd": tiny}, nil); err != nil {
		return err
	}
	code, body, retryAfter, err := h.guestGatewayCall(ctx, h.alice)
	if err != nil {
		return err
	}
	if code != http.StatusTooManyRequests || !strings.Contains(body, "loftbox_budget") || retryAfter == "" {
		return fmt.Errorf("monthly budget refusal: code=%d retryAfter=%q body=%s", code, retryAfter, body)
	}

	restoreBudget := max(orig.BudgetUSD, after.SpentUSD+10)
	if err := h.admin.patchJSON(ctx, devPortalURL+"/api/admin/gateway/keys/"+string(h.alice.id), map[string]any{
		"budgetUsd":      restoreBudget,
		"hourlyLimitUsd": tiny,
	}, nil); err != nil {
		return err
	}
	code, body, retryAfter, err = h.guestGatewayCall(ctx, h.alice)
	if err != nil {
		return err
	}
	if code != http.StatusTooManyRequests || !strings.Contains(body, "loftbox_budget") || retryAfter == "" {
		return fmt.Errorf("hourly budget refusal: code=%d retryAfter=%q body=%s", code, retryAfter, body)
	}
	return nil
}

func (h *hostCheck) guestGatewayCall(ctx context.Context, s *devSession) (int, string, string, error) {
	script := `python3 - <<'PY'
import json, os, urllib.request, urllib.error
req = urllib.request.Request(
    os.environ["LOFT_GATEWAY_URL"].rstrip("/") + "/v1/chat/completions",
    data=json.dumps({"model": "stub-openai-completions", "messages": [{"role": "user", "content": "hi"}]}).encode(),
    headers={"Authorization": "Bearer " + os.environ["LOFT_GATEWAY_KEY"], "Content-Type": "application/json"},
    method="POST",
)
try:
    with urllib.request.urlopen(req, timeout=10) as r:
        print(json.dumps({"code": r.status, "retry": r.headers.get("Retry-After", ""), "body": r.read().decode("utf8", "replace")}))
except urllib.error.HTTPError as e:
    print(json.dumps({"code": e.code, "retry": e.headers.get("Retry-After", ""), "body": e.read().decode("utf8", "replace")}))
PY`
	out, rc, err := s.termExec(ctx, script)
	if err != nil || rc != 0 {
		return 0, "", "", fmt.Errorf("gateway call script rc=%d err=%w out=%s", rc, err, out)
	}
	var res struct {
		Code  int    `json:"code"`
		Retry string `json:"retry"`
		Body  string `json:"body"`
	}
	if err := json.Unmarshal([]byte(strings.TrimSpace(out)), &res); err != nil {
		return 0, "", "", fmt.Errorf("decode gateway call (%q): %w", out, err)
	}
	return res.Code, res.Body, res.Retry, nil
}

func (h *hostCheck) checkSuspend(ctx context.Context) error {
	if _, code, err := h.admin.doText(ctx, h.admin.client, http.MethodPost, devPortalURL+"/api/admin/tenants/"+string(h.bob.id)+"/suspend", nil, nil); err != nil || code >= 300 {
		return fmt.Errorf("suspend bob: code=%d err=%w", code, err)
	}
	defer func() {
		_, _, _ = h.admin.doText(ctx, h.admin.client, http.MethodPost, devPortalURL+"/api/admin/tenants/"+string(h.bob.id)+"/resume", nil, nil)
	}()

	var list []struct {
		ID tenant.ID     `json:"id"`
		VM portal.VMView `json:"vm"`
	}
	if err := h.admin.getJSON(ctx, devPortalURL+"/api/admin/tenants", &list); err != nil {
		return err
	}
	foundStopped := false
	for _, item := range list {
		if item.ID == h.bob.id {
			foundStopped = item.VM.State == portal.Stopped
		}
	}
	if !foundStopped {
		return errors.New("suspended tenant VM did not stop")
	}

	var k gateway.Key
	if err := h.admin.getJSON(ctx, devPortalURL+"/api/admin/gateway/keys/"+string(h.bob.id), &k); err != nil {
		return err
	}
	if !k.Disabled {
		return errors.New("suspended tenant gateway key was not disabled")
	}
	_, wakeCode, err := h.bob.doText(ctx, h.bob.client, http.MethodPost, devPortalURL+"/api/wake", nil, nil)
	if err != nil {
		return err
	}
	if wakeCode != http.StatusUnauthorized {
		return fmt.Errorf("suspended tenant stale-session /api/wake status = %d, want 401", wakeCode)
	}
	suspendedLogin, err := newDevSession()
	if err != nil {
		return err
	}
	if err := suspendedLogin.expectSignInRefusal(ctx, "bob@loftbox.test", "suspended"); err != nil {
		return fmt.Errorf("suspended tenant login: %w", err)
	}
	if _, code, err := h.admin.doText(ctx, h.admin.client, http.MethodPost, devPortalURL+"/api/admin/tenants/"+string(h.bob.id)+"/resume", nil, nil); err != nil || code >= 300 {
		return fmt.Errorf("resume bob: code=%d err=%w", code, err)
	}
	if err := h.admin.getJSON(ctx, devPortalURL+"/api/admin/gateway/keys/"+string(h.bob.id), &k); err != nil {
		return err
	}
	if k.Disabled {
		return errors.New("resumed tenant gateway key stayed disabled")
	}
	if h.bob, err = h.signedInSession(ctx, "bob@loftbox.test", portal.RoleUser); err != nil {
		return fmt.Errorf("re-sign in resumed bob: %w", err)
	}
	return nil
}

func (h *hostCheck) checkComputerUse(ctx context.Context) error {
	cuaCall := func(cmd string, params map[string]any) (map[string]any, error) {
		payload, _ := json.Marshal(map[string]any{"command": cmd, "params": params})
		script := fmt.Sprintf(`python3 - <<'PY'
import json, urllib.request
req = urllib.request.Request("http://127.0.0.1:8001/cmd", data=%q.encode(), headers={"Content-Type": "application/json"}, method="POST")
with urllib.request.urlopen(req, timeout=10) as r:
    text = r.read().decode("utf8", "replace")
for line in text.splitlines():
    if line.startswith("data: "):
        print(line[6:])
        break
else:
    print(text)
PY`, string(payload))
		out, rc, err := h.alice.termExec(ctx, script)
		if err != nil || rc != 0 {
			return nil, fmt.Errorf("cua %s rc=%d err=%w out=%s", cmd, rc, err, out)
		}
		var res map[string]any
		if err := json.Unmarshal([]byte(strings.TrimSpace(out)), &res); err != nil {
			return nil, fmt.Errorf("cua %s json (%q): %w", cmd, out, err)
		}
		return res, nil
	}

	shot, err := cuaCall("screenshot", map[string]any{})
	shotImg, _ := shot["image_data"].(string)
	if err != nil || shot["success"] != true || shotImg == "" {
		return fmt.Errorf("cua screenshot failed: err=%w res=%v", err, shot)
	}
	click, err := cuaCall("left_click", map[string]any{"x": 25, "y": 25})
	if err != nil || click["success"] != true {
		return fmt.Errorf("cua left_click failed: err=%w res=%v", err, click)
	}
	typed, err := cuaCall("type_text", map[string]any{"text": "hi"})
	if err != nil || typed["success"] != true {
		return fmt.Errorf("cua type_text failed: err=%w res=%v", err, typed)
	}
	execRes, err := cuaCall("run_command", map[string]any{"command": "id"})
	if err != nil || execRes["success"] != false || execRes["error"] != "kind_not_allowed" {
		return fmt.Errorf("cua run_command expected kind_not_allowed denial, got err=%w res=%v", err, execRes)
	}

	vncWS, err := h.alice.dialDesktopControl(ctx)
	if err != nil {
		return fmt.Errorf("desktop control takeover: %w", err)
	}
	defer vncWS.Close(websocket.StatusNormalClosure, "")

	if err := h.alice.waitDesktopControl(ctx, true); err != nil {
		return err
	}
	shotWhileHeld, err := cuaCall("screenshot", map[string]any{})
	if err != nil || shotWhileHeld["success"] != true {
		return fmt.Errorf("cua screenshot during takeover failed: err=%w res=%v", err, shotWhileHeld)
	}
	deniedClick, err := cuaCall("left_click", map[string]any{"x": 25, "y": 25})
	if err != nil || deniedClick["success"] != false || deniedClick["error"] != "human_has_control" {
		return fmt.Errorf("cua input during takeover expected human_has_control, got err=%w res=%v", err, deniedClick)
	}

	vncWS.Close(websocket.StatusNormalClosure, "")
	if err := h.alice.waitDesktopControl(ctx, false); err != nil {
		return err
	}
	releasedClick, err := cuaCall("left_click", map[string]any{"x": 25, "y": 25})
	if err != nil || releasedClick["success"] != true {
		return fmt.Errorf("cua click after release failed: err=%w res=%v", err, releasedClick)
	}
	return nil
}

func (h *hostCheck) checkSlotsQueueAndPersistence(ctx context.Context) error {
	if err := h.alice.putFile(ctx, "/files/persist.txt", "survives-rebind"); err != nil {
		return err
	}
	for _, id := range []tenant.ID{h.alice.id, h.bob.id} {
		if _, _, err := h.admin.doText(ctx, h.admin.client, http.MethodPost, devPortalURL+"/api/admin/tenants/"+string(id)+"/stop", nil, nil); err != nil {
			return err
		}
	}
	if err := h.verifyActionsLog(ctx); err != nil {
		return err
	}

	restorePortal, err := h.overridePortalCapacityOne(ctx)
	if err != nil {
		return err
	}
	defer restorePortal()
	defer func() {
		_, _, _ = h.admin.doText(ctx, h.admin.client, http.MethodPost, devPortalURL+"/api/admin/tenants/"+string(h.alice.id)+"/stop", nil, nil)
		_, _, _ = h.admin.doText(ctx, h.admin.client, http.MethodPost, devPortalURL+"/api/admin/tenants/"+string(h.bob.id)+"/stop", nil, nil)
	}()

	if _, err := h.alice.wakeAndEnter(ctx); err != nil {
		return fmt.Errorf("wake alice with capacity=1: %w", err)
	}
	if _, code, err := h.bob.doText(ctx, h.bob.client, http.MethodPost, devPortalURL+"/api/wake", nil, nil); err != nil || code >= 300 {
		return fmt.Errorf("wake bob while full: code=%d err=%w", code, err)
	}
	var bobView portal.VMView
	if err := h.bob.getJSON(ctx, devPortalURL+"/api/workspace", &bobView); err != nil {
		return err
	}
	if bobView.State != portal.Queued || bobView.Queue != 1 {
		return fmt.Errorf("expected bob queued at position 1, got %+v", bobView)
	}

	if _, err := h.bob.waitRunning(ctx, 150*time.Second); err != nil {
		return fmt.Errorf("bob did not promote from queue after alice idled: %w", err)
	}
	var aliceView portal.VMView
	if err := h.alice.getJSON(ctx, devPortalURL+"/api/workspace", &aliceView); err != nil {
		return err
	}
	if aliceView.State != portal.Stopped {
		return fmt.Errorf("expected alice stopped after idle, got %+v", aliceView)
	}

	if _, _, err := h.admin.doText(ctx, h.admin.client, http.MethodPost, devPortalURL+"/api/admin/tenants/"+string(h.bob.id)+"/stop", nil, nil); err != nil {
		return err
	}
	if _, err := h.alice.wakeAndEnter(ctx); err != nil {
		return fmt.Errorf("rebind alice after bob stopped: %w", err)
	}
	persisted, code, err := h.alice.doText(ctx, h.alice.client, http.MethodGet, devWSURL+"/files/persist.txt", nil, nil)
	if err != nil || code != http.StatusOK || persisted != "survives-rebind" {
		return fmt.Errorf("persisted data did not survive rebind: code=%d body=%q err=%w", code, persisted, err)
	}
	return nil
}

func (h *hostCheck) hostBash(ctx context.Context, script string) ([]byte, error) {
	c := exec.CommandContext(ctx, "ssh", h.env.sshArgs("bash", "-s")...)
	c.Stdin = strings.NewReader(script)
	out, err := c.CombinedOutput()
	if err != nil {
		return out, fmt.Errorf("ssh bash -s: %w (%s)", err, strings.TrimSpace(string(out)))
	}
	return out, nil
}

func (h *hostCheck) verifyActionsLog(ctx context.Context) error {
	script := `set -e
DBG=$(command -v debugfs || ls /nix/store/*-e2fsprogs*/bin/debugfs /nix/store/*-e2fsprogs*/sbin/debugfs 2>/dev/null | head -n1)
"$DBG" -R "cat /actions.jsonl" /var/lib/loftbox/tenants/` + string(h.alice.id) + `/state.img`
	out, err := h.hostBash(ctx, script)
	if err != nil {
		return fmt.Errorf("read actions.jsonl from state.img: %w", err)
	}
	text := string(out)
	for _, needle := range []string{
		`"action":"screenshot","decision":"allow"`,
		`"action":"left_click","decision":"allow"`,
		`"action":"type_text","decision":"allow"`,
		`"action":"run_command","decision":"deny:kind_not_allowed"`,
		`"action":"left_click","decision":"deny:human_has_control"`,
	} {
		if !strings.Contains(text, needle) {
			return fmt.Errorf("actions.jsonl missing %s", needle)
		}
	}
	return nil
}

func (h *hostCheck) overridePortalCapacityOne(ctx context.Context) (func(), error) {
	rawCfg, err := h.env.output(ctx, h.env.root, "ssh", h.env.sshArgs("cat", "/etc/loftbox/portal.json")...)
	if err != nil {
		return nil, fmt.Errorf("read /etc/loftbox/portal.json: %w", err)
	}
	var cfg map[string]any
	if err := json.Unmarshal(rawCfg, &cfg); err != nil {
		return nil, fmt.Errorf("parse portal.json: %w", err)
	}
	cfg["capacity"] = 1
	cfg["idleTimeout"] = "15s"
	overrideRaw, _ := json.MarshalIndent(cfg, "", "  ")

	execRaw, err := h.env.output(ctx, h.env.root, "ssh", h.env.sshArgs("systemctl", "show", "-p", "ExecStart", "--value", "loftbox-portal")...)
	if err != nil {
		return nil, fmt.Errorf("inspect portal ExecStart: %w", err)
	}
	loftboxBin := strings.Fields(strings.TrimPrefix(strings.TrimSpace(string(execRaw)), "{ path="))[0]
	if idx := strings.Index(string(execRaw), "argv[]="); idx >= 0 {
		rest := string(execRaw)[idx+len("argv[]="):]
		loftboxBin = strings.Fields(rest)[0]
	}
	loftboxBin = strings.TrimRight(loftboxBin, ";")

	b64Cfg := base64.StdEncoding.EncodeToString(overrideRaw)
	dropIn := "[Service]\nExecStart=\nExecStart=" + loftboxBin + " portal -config /var/lib/loftbox/check-portal.json\n"
	b64Drop := base64.StdEncoding.EncodeToString([]byte(dropIn))
	setupCmd := fmt.Sprintf("printf '%%s' %q | base64 -d > /var/lib/loftbox/check-portal.json && chmod 0644 /var/lib/loftbox/check-portal.json && mkdir -p /run/systemd/system/loftbox-portal.service.d && printf '%%s' %q | base64 -d > /run/systemd/system/loftbox-portal.service.d/99-check-host.conf && systemctl daemon-reload && systemctl restart loftbox-portal", b64Cfg, b64Drop)
	if _, err := h.hostBash(ctx, setupCmd); err != nil {
		return nil, fmt.Errorf("apply capacity=1 drop-in: %w", err)
	}

	restore := func() {
		cleanCmd := "rm -f /run/systemd/system/loftbox-portal.service.d/99-check-host.conf /var/lib/loftbox/check-portal.json && rmdir /run/systemd/system/loftbox-portal.service.d 2>/dev/null || true; systemctl daemon-reload && systemctl restart loftbox-portal"
		_, _ = h.hostBash(ctx, cleanCmd)
		_ = h.env.waitFor(ctx, time.Minute, func(ctx context.Context) bool { return devHealthz(ctx) == nil })
	}
	if err := h.env.waitFor(ctx, time.Minute, func(ctx context.Context) bool { return devHealthz(ctx) == nil }); err != nil {
		restore()
		return nil, fmt.Errorf("portal healthz after capacity=1 override: %w", err)
	}
	return restore, nil
}

func (h *hostCheck) gatewayRequests(ctx context.Context, id tenant.ID) ([]gateway.Request, error) {
	var reqs []gateway.Request
	err := h.admin.getJSON(ctx, devPortalURL+"/api/admin/gateway/requests?limit=200&tenant="+url.QueryEscape(string(id)), &reqs)
	return reqs, err
}

type devSession struct {
	client   *http.Client
	noRedir  *http.Client
	wsClient *http.Client
	id       tenant.ID
	email    string
}

type devSignInError struct{ reason string }

func (e *devSignInError) Error() string { return "portal sign-in: " + e.reason }

func portalSignInFailure(u *url.URL) error {
	if u.Scheme+"://"+u.Host == devPortalURL && u.Path == "/" {
		if reason := u.Query().Get("error"); reason != "" {
			return &devSignInError{reason: reason}
		}
	}
	return nil
}

func (s *devSession) expectSignInRefusal(ctx context.Context, email, reason string) error {
	code, err := s.login(ctx, email, devPassword)
	var failure *devSignInError
	if !errors.As(err, &failure) {
		if err != nil {
			return err
		}
		return fmt.Errorf("login returned %d without a %q refusal", code, reason)
	}
	if code != http.StatusOK || failure.reason != reason {
		return fmt.Errorf("login returned %d with refusal %q, want 200 with %q", code, failure.reason, reason)
	}
	_, code, err = s.doText(ctx, s.client, http.MethodGet, devPortalURL+"/api/me", nil, nil)
	if err != nil {
		return err
	}
	if code != http.StatusUnauthorized {
		return fmt.Errorf("refused login /api/me = %d, want 401", code)
	}
	return nil
}

func newDevSession() (*devSession, error) {
	tr := httpx.Transport()
	dialer := &net.Dialer{Timeout: 10 * time.Second}
	tr.DialContext = func(ctx context.Context, network, address string) (net.Conn, error) {
		if address == "portal.loftbox.localhost:8080" || address == "ws.loftbox.localhost:8080" {
			address = "127.0.0.1:8080"
		}
		return dialer.DialContext(ctx, network, address)
	}
	jar, err := cookiejar.New(nil)
	if err != nil {
		return nil, err
	}
	c := httpx.ClientFor(tr, 30*time.Second)
	c.Jar = jar
	c.CheckRedirect = nil
	nr := httpx.ClientFor(tr, 30*time.Second)
	nr.Jar = jar
	nr.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	wc := httpx.ClientFor(tr, 0)
	wc.Jar = jar
	return &devSession{client: c, noRedir: nr, wsClient: wc}, nil
}

func (s *devSession) login(ctx context.Context, email, password string) (int, error) {
	var providers []struct {
		Name string `json:"name"`
	}
	if err := s.getJSON(ctx, devPortalURL+"/api/providers", &providers); err != nil {
		return 0, fmt.Errorf("providers: %w", err)
	}
	startURL := devPortalURL + "/login"
	if len(providers) > 0 {
		startURL += "?provider=" + url.QueryEscape(providers[0].Name)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, startURL, nil)
	if err != nil {
		return 0, err
	}
	resp, err := s.client.Do(req)
	if err != nil {
		return 0, err
	}

	for hop := 0; hop < 10; hop++ {
		raw, readErr := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
		resp.Body.Close()
		if readErr != nil {
			return resp.StatusCode, readErr
		}
		if resp.StatusCode == http.StatusForbidden {
			return resp.StatusCode, nil
		}
		if err := portalSignInFailure(resp.Request.URL); err != nil {
			return resp.StatusCode, err
		}
		if resp.Request.URL.Host == "ws.loftbox.localhost:8080" || (resp.Request.URL.Host == "portal.loftbox.localhost:8080" && resp.Request.URL.Path == "/wake") {
			return http.StatusOK, nil
		}
		ct := resp.Header.Get("Content-Type")
		if !strings.Contains(ct, "html") {
			return resp.StatusCode, fmt.Errorf("unexpected response status=%d url=%s", resp.StatusCode, resp.Request.URL.String())
		}
		actionURL, formVals, ok := parseDexForm(resp.Request.URL, string(raw), email, password)
		if !ok {
			if resp.StatusCode >= 400 {
				return resp.StatusCode, nil
			}
			return resp.StatusCode, fmt.Errorf("no login form found at %s", resp.Request.URL.String())
		}
		postReq, err := http.NewRequestWithContext(ctx, http.MethodPost, actionURL, strings.NewReader(formVals.Encode()))
		if err != nil {
			return 0, err
		}
		postReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		resp, err = s.client.Do(postReq)
		if err != nil {
			return 0, err
		}
	}
	resp.Body.Close()
	return 0, errors.New("too many login form hops")
}

func parseDexForm(base *url.URL, body, email, password string) (string, url.Values, bool) {
	forms := reForm.FindAllStringSubmatch(body, -1)
	for _, f := range forms {
		attrs := parseAttrs(f[1])
		action := html.UnescapeString(attrs["action"])
		if action == "" {
			action = base.String()
		}
		u, err := base.Parse(action)
		if err != nil {
			continue
		}
		vals := url.Values{}
		hasLogin := false
		hasApproval := false
		for _, inp := range reInput.FindAllStringSubmatch(f[2], -1) {
			ia := parseAttrs(inp[2])
			name := html.UnescapeString(ia["name"])
			val := html.UnescapeString(ia["value"])
			if name == "" {
				continue
			}
			typ := strings.ToLower(ia["type"])
			switch name {
			case "login":
				hasLogin = true
				vals.Set("login", email)
			case "password":
				vals.Set("password", password)
			case "approval":
				if val == "approve" {
					hasApproval = true
					vals.Set("approval", "approve")
				}
			default:
				if typ == "hidden" || typ == "" || typ == "text" {
					vals.Set(name, val)
				}
			}
		}
		if hasLogin || hasApproval {
			return u.String(), vals, true
		}
	}
	return "", nil, false
}

func parseAttrs(raw string) map[string]string {
	out := map[string]string{}
	for _, m := range reAttr.FindAllStringSubmatch(raw, -1) {
		val := m[2]
		if val == "" {
			val = m[3]
		}
		if val == "" {
			val = m[4]
		}
		out[strings.ToLower(m[1])] = val
	}
	return out
}

func (s *devSession) me(ctx context.Context) (struct {
	Tenant tenant.ID   `json:"tenant"`
	Email  string      `json:"email"`
	Role   portal.Role `json:"role"`
}, error) {
	var out struct {
		Tenant tenant.ID   `json:"tenant"`
		Email  string      `json:"email"`
		Role   portal.Role `json:"role"`
	}
	err := s.getJSON(ctx, devPortalURL+"/api/me", &out)
	return out, err
}

func (s *devSession) wakeAndEnter(ctx context.Context) (addr.Slot, error) {
	body, code, err := s.doText(ctx, s.client, http.MethodPost, devPortalURL+"/api/wake", nil, nil)
	if err != nil {
		return 0, fmt.Errorf("POST /api/wake: %w", err)
	}
	if code >= 300 {
		return 0, fmt.Errorf("POST /api/wake status=%d body=%s", code, body)
	}
	slot, err := s.waitRunning(ctx, 180*time.Second)
	if err != nil {
		return 0, err
	}
	body, code, err = s.doText(ctx, s.client, http.MethodGet, devPortalURL+"/", nil, nil)
	if err != nil {
		return 0, fmt.Errorf("enter workspace: %w", err)
	}
	if code >= 400 {
		return 0, fmt.Errorf("enter workspace status=%d body=%s", code, body)
	}
	if err := s.waitReady(ctx); err != nil {
		return 0, err
	}
	return slot, nil
}

func (s *devSession) waitRunning(ctx context.Context, within time.Duration) (addr.Slot, error) {
	deadline := time.Now().Add(within)
	for {
		var view portal.VMView
		if err := s.getJSON(ctx, devPortalURL+"/api/workspace", &view); err != nil {
			return 0, err
		}
		switch view.State {
		case portal.Running:
			if view.Slot == nil {
				return 0, errors.New("running VM missing slot")
			}
			return *view.Slot, nil
		case portal.Failed:
			return 0, fmt.Errorf("VM failed: %s", view.Reason)
		}
		if !time.Now().Before(deadline) {
			return 0, fmt.Errorf("VM stayed in state %q after %s", view.State, within)
		}
		if err := clock.Wait(ctx, clock.Real{}, 2*time.Second); err != nil {
			return 0, err
		}
	}
}

func (s *devSession) waitReady(ctx context.Context) error {
	deadline := time.Now().Add(45 * time.Second)
	for {
		var st portal.LoftdStatus
		err := s.getJSON(ctx, devWSURL+"/status", &st)
		if err == nil && st.Ready {
			return nil
		}
		if !time.Now().Before(deadline) {
			return fmt.Errorf("loftd /status not ready: err=%w", err)
		}
		if err := clock.Wait(ctx, clock.Real{}, time.Second); err != nil {
			return err
		}
	}
}

func (s *devSession) checkDesktopRunning(ctx context.Context, want bool) error {
	var st struct {
		Desktop struct {
			Running bool `json:"running"`
		} `json:"desktop"`
		Cua struct {
			OK bool `json:"ok"`
		} `json:"cua"`
	}
	if err := s.getJSON(ctx, devWSURL+"/status", &st); err != nil {
		return err
	}
	if st.Desktop.Running != want || st.Cua.OK != want {
		return fmt.Errorf("desktop running=%v, cua ready=%v, want both %v", st.Desktop.Running, st.Cua.OK, want)
	}
	return nil
}

func (s *devSession) waitDesktopControl(ctx context.Context, want bool) error {
	deadline := time.Now().Add(15 * time.Second)
	for {
		var st portal.LoftdStatus
		err := s.getJSON(ctx, devWSURL+"/status", &st)
		if err == nil && st.Desktop.Control == want {
			return nil
		}
		if !time.Now().Before(deadline) {
			return fmt.Errorf("desktop.control did not become %v", want)
		}
		if err := clock.Wait(ctx, clock.Real{}, 200*time.Millisecond); err != nil {
			return err
		}
	}
}

func (s *devSession) putFile(ctx context.Context, path, content string) error {
	_, code, err := s.doText(ctx, s.client, http.MethodPut, devWSURL+path, strings.NewReader(content), nil)
	if err != nil {
		return err
	}
	if code >= 300 {
		return fmt.Errorf("PUT %s status=%d", path, code)
	}
	return nil
}

func (s *devSession) doText(ctx context.Context, client *http.Client, method, target string, body io.Reader, hdr http.Header) (string, int, error) {
	req, err := http.NewRequestWithContext(ctx, method, target, body)
	if err != nil {
		return "", 0, err
	}
	if method != http.MethodGet && method != http.MethodHead && strings.HasPrefix(target, devPortalURL) {
		req.Header.Set("Origin", devPortalURL)
	}
	for k, vals := range hdr {
		for _, v := range vals {
			req.Header.Add(k, v)
		}
	}
	resp, err := client.Do(req)
	if err != nil {
		return "", 0, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	return string(raw), resp.StatusCode, err
}

func (s *devSession) getJSON(ctx context.Context, target string, dst any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return err
	}
	resp, err := s.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return fmt.Errorf("GET %s status=%d body=%s", target, resp.StatusCode, string(raw))
	}
	return json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(dst)
}

func (s *devSession) sendJSON(ctx context.Context, method, target string, in, out any) error {
	raw, err := json.Marshal(in)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, method, target, bytes.NewReader(raw))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	if method != http.MethodGet && method != http.MethodHead && strings.HasPrefix(target, devPortalURL) {
		req.Header.Set("Origin", devPortalURL)
	}
	resp, err := s.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return fmt.Errorf("%s %s status=%d body=%s", method, target, resp.StatusCode, string(msg))
	}
	if out != nil {
		return json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(out)
	}
	return nil
}

func (s *devSession) putJSON(ctx context.Context, target string, in, out any) error {
	return s.sendJSON(ctx, http.MethodPut, target, in, out)
}

func (s *devSession) patchJSON(ctx context.Context, target string, in, out any) error {
	return s.sendJSON(ctx, http.MethodPatch, target, in, out)
}

func (s *devSession) postExpect(ctx context.Context, target string, in any) error {
	var body io.Reader
	if in != nil {
		raw, _ := json.Marshal(in)
		body = bytes.NewReader(raw)
	}
	bodyStr, code, err := s.doText(ctx, s.client, http.MethodPost, target, body, nil)
	if err != nil {
		return fmt.Errorf("POST %s: %w", target, err)
	}
	if code >= 300 {
		return fmt.Errorf("POST %s status=%d body=%s", target, code, bodyStr)
	}
	return nil
}

func wsWriteJSON(ctx context.Context, ws *websocket.Conn, v any) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return ws.Write(ctx, websocket.MessageText, raw)
}

func wsReadJSON(ctx context.Context, ws *websocket.Conn, dst any) error {
	_, raw, err := ws.Read(ctx)
	if err != nil {
		return err
	}
	return json.Unmarshal(raw, dst)
}

func (h *hostCheck) checkDesktopViewer(ctx context.Context, s *devSession) error {
	vctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	ws, _, err := websocket.Dial(vctx, devWSURL+"/desktop/ws", &websocket.DialOptions{HTTPClient: s.wsClient})
	if err != nil {
		return fmt.Errorf("dial /desktop/ws: %w", err)
	}
	defer ws.Close(websocket.StatusNormalClosure, "")
	reader := &rfbReader{ctx: vctx, ws: ws}
	raw, err := reader.bytes(12)
	if err != nil {
		return fmt.Errorf("server version: %w", err)
	}
	if !bytes.HasPrefix(raw, []byte("RFB 003.")) || raw[11] != '\n' {
		return fmt.Errorf("server version %q", raw)
	}
	version := string(raw[8:11])
	if version != "003" && version != "007" && version != "008" {
		return fmt.Errorf("server version %q is not one the viewer filter speaks", raw)
	}
	if err := ws.Write(vctx, websocket.MessageBinary, raw); err != nil {
		return fmt.Errorf("client version: %w", err)
	}
	if version == "003" {
		offered, err := reader.bytes(4)
		if err != nil {
			return fmt.Errorf("security type: %w", err)
		}
		if binary.BigEndian.Uint32(offered) != 1 {
			return fmt.Errorf("security types %v: only None runs over the guest socket", offered)
		}
	} else {
		count, err := reader.bytes(1)
		if err != nil {
			return fmt.Errorf("security types: %w", err)
		}
		types, err := reader.bytes(int(count[0]))
		if err != nil {
			return fmt.Errorf("security types: %w", err)
		}
		if !slices.Contains(types, byte(1)) {
			return fmt.Errorf("security types %v: only None runs over the guest socket", types)
		}
	}
	if err := ws.Write(vctx, websocket.MessageBinary, []byte{1}); err != nil {
		return fmt.Errorf("security choice: %w", err)
	}
	if version == "008" {
		result, err := reader.bytes(4)
		if err != nil {
			return fmt.Errorf("security result: %w", err)
		}
		if binary.BigEndian.Uint32(result) != 0 {
			return fmt.Errorf("security result %v", result)
		}
	}
	if err := ws.Write(vctx, websocket.MessageBinary, []byte{1}); err != nil {
		return fmt.Errorf("client init: %w", err)
	}
	init, err := reader.bytes(24)
	if err != nil {
		return fmt.Errorf("server init: %w", err)
	}
	width, height := binary.BigEndian.Uint16(init[0:2]), binary.BigEndian.Uint16(init[2:4])
	if width == 0 || height == 0 {
		return fmt.Errorf("server init %dx%d", width, height)
	}
	return nil
}

type rfbReader struct {
	ctx  context.Context
	ws   *websocket.Conn
	left []byte
}

func (r *rfbReader) bytes(n int) ([]byte, error) {
	for len(r.left) < n {
		_, message, err := r.ws.Read(r.ctx)
		if err != nil {
			return nil, err
		}
		r.left = append(r.left, message...)
	}
	out := r.left[:n]
	r.left = r.left[n:]
	return out, nil
}

func (s *devSession) termExec(ctx context.Context, script string) (string, int, error) {
	tCtx, cancel := context.WithTimeout(ctx, 120*time.Second)
	defer cancel()
	ws, _, err := websocket.Dial(tCtx, devWSURL+"/terminal/ws", &websocket.DialOptions{HTTPClient: s.wsClient})
	if err != nil {
		return "", 0, fmt.Errorf("dial terminal: %w", err)
	}
	defer ws.Close(websocket.StatusNormalClosure, "")
	ws.SetReadLimit(16 << 20)

	if err := wsWriteJSON(tCtx, ws, map[string]any{"type": "resize", "cols": 8192, "rows": 64}); err != nil {
		return "", 0, err
	}
	tag := strconv.FormatInt(time.Now().UnixNano(), 36)
	prime := fmt.Sprintf("stty -echo 2>/dev/null; PS1=''; PROMPT_COMMAND=''; printf '__RDY''_%s__\\n'\n", tag)
	if err := wsWriteJSON(tCtx, ws, map[string]any{"type": "input", "data": prime}); err != nil {
		return "", 0, err
	}
	readyMarker := "__RDY_" + tag + "__\n"
	var pre strings.Builder
	for {
		_, data, err := ws.Read(tCtx)
		if err != nil {
			return pre.String(), 0, fmt.Errorf("prime terminal ws: %w", err)
		}
		pre.WriteString(strings.ReplaceAll(string(data), "\r\n", "\n"))
		if strings.Contains(pre.String(), readyMarker) {
			break
		}
	}

	b64 := base64.StdEncoding.EncodeToString([]byte(script))
	cmd := fmt.Sprintf("{ printf '__BEG''_%s__\\n'; printf '%%s' %q | base64 -d | bash -s; rc=$?; printf '\\n__END''_%s__:%%d\\n' \"$rc\"; }\n", tag, b64, tag)
	if err := wsWriteJSON(tCtx, ws, map[string]any{"type": "input", "data": cmd}); err != nil {
		return "", 0, err
	}

	beginMarker := "__BEG_" + tag + "__\n"
	endMarker := "__END_" + tag + "__:"
	var buf strings.Builder
	for {
		_, data, err := ws.Read(tCtx)
		if err != nil {
			return buf.String(), 0, fmt.Errorf("read terminal ws: %w", err)
		}
		buf.WriteString(strings.ReplaceAll(string(data), "\r\n", "\n"))
		text := buf.String()
		bIdx := strings.Index(text, beginMarker)
		if bIdx < 0 {
			continue
		}
		afterBegin := text[bIdx+len(beginMarker):]
		eIdx := strings.Index(afterBegin, endMarker)
		if eIdx < 0 {
			continue
		}
		tail := afterBegin[eIdx+len(endMarker):]
		nl := strings.IndexByte(tail, '\n')
		if nl < 0 {
			continue
		}
		rcStr := strings.TrimSpace(tail[:nl])
		rc, convErr := strconv.Atoi(rcStr)
		if convErr != nil {
			return afterBegin[:eIdx], -1, fmt.Errorf("parse exit code %q: %w", rcStr, convErr)
		}
		return strings.TrimRight(afterBegin[:eIdx], "\n"), rc, nil
	}
}

func (s *devSession) acpDial(ctx context.Context) (*websocket.Conn, []acpAgentInfo, error) {
	ws, _, err := websocket.Dial(ctx, devWSURL+"/acp/ws", &websocket.DialOptions{HTTPClient: s.wsClient})
	if err != nil {
		return nil, nil, fmt.Errorf("dial /acp/ws: %w", err)
	}
	ws.SetReadLimit(16 << 20)
	for {
		var msg struct {
			Type   string         `json:"type"`
			Agents []acpAgentInfo `json:"agents"`
			Error  string         `json:"error"`
		}
		if err := wsReadJSON(ctx, ws, &msg); err != nil {
			ws.Close(websocket.StatusNormalClosure, "")
			return nil, nil, fmt.Errorf("read /acp/ws agents: %w", err)
		}
		if msg.Type == "agents" {
			return ws, msg.Agents, nil
		}
	}
}

func acpNewSession(ctx context.Context, ws *websocket.Conn, agentName string) (string, error) {
	if err := wsWriteJSON(ctx, ws, map[string]any{"type": "session.new", "agent": agentName}); err != nil {
		return "", err
	}
	for {
		var msg struct {
			Type    string `json:"type"`
			Message string `json:"message"`
			Session *struct {
				ID string `json:"id"`
			} `json:"session"`
		}
		if err := wsReadJSON(ctx, ws, &msg); err != nil {
			return "", err
		}
		switch msg.Type {
		case "error":
			return "", errors.New(msg.Message)
		case "session":
			if msg.Session == nil || msg.Session.ID == "" {
				return "", errors.New("session message missing id")
			}
			return msg.Session.ID, nil
		}
	}
}

func acpNewStubSession(ctx context.Context, ws *websocket.Conn, agentName string) (string, error) {
	id, err := acpNewSession(ctx, ws, agentName)
	if err != nil {
		return "", err
	}
	const model = "stub-openai-completions"
	const requestID = "check-host-stub-model"
	if err := wsWriteJSON(ctx, ws, map[string]string{"type": "config", "id": id, "configId": "model", "value": model, "requestId": requestID}); err != nil {
		return "", err
	}
	for {
		var msg struct {
			Type          string `json:"type"`
			RequestID     string `json:"requestId"`
			Message       string `json:"message"`
			ConfigOptions []struct {
				ID           string `json:"id"`
				CurrentValue string `json:"currentValue"`
			} `json:"configOptions"`
		}
		if err := wsReadJSON(ctx, ws, &msg); err != nil {
			return "", err
		}
		if msg.RequestID != requestID {
			continue
		}
		if msg.Type == "error" {
			return "", errors.New(msg.Message)
		}
		if msg.Type != "config.result" {
			continue
		}
		for _, opt := range msg.ConfigOptions {
			if opt.ID == "model" && opt.CurrentValue == model {
				return id, nil
			}
		}
		return "", errors.New("scripted host checks require the stub model")
	}
}

type acpTurnResult struct {
	status     string
	stopReason string
	permCount  int
	joined     string
	text       string
}

func appendACPUpdate(rawUpdates, chunkText *strings.Builder, update json.RawMessage) {
	rawUpdates.Write(update)
	rawUpdates.WriteByte('\n')
	var u struct {
		SessionUpdate string `json:"sessionUpdate"`
		Content       struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"content"`
	}
	if json.Unmarshal(update, &u) == nil && (u.SessionUpdate == "agent_message_chunk" || u.SessionUpdate == "user_message_chunk") && u.Content.Type == "text" {
		chunkText.WriteString(u.Content.Text)
	}
}

func acpPrompt(ctx context.Context, ws *websocket.Conn, sessID, content string) (acpTurnResult, error) {
	if err := wsWriteJSON(ctx, ws, map[string]any{"type": "prompt", "id": sessID, "content": content}); err != nil {
		return acpTurnResult{}, err
	}
	var out acpTurnResult
	var updates, chunkText strings.Builder
	for {
		var msg struct {
			Type       string          `json:"type"`
			ID         string          `json:"id"`
			Status     string          `json:"status"`
			StopReason string          `json:"stopReason"`
			Error      string          `json:"error"`
			Message    string          `json:"message"`
			Busy       *bool           `json:"busy"`
			RequestID  string          `json:"requestId"`
			Update     json.RawMessage `json:"update"`
			Options    []struct {
				OptionID string `json:"optionId"`
				Kind     string `json:"kind"`
			} `json:"options"`
		}
		if err := wsReadJSON(ctx, ws, &msg); err != nil {
			return out, err
		}
		if msg.ID != "" && msg.ID != sessID {
			continue
		}
		switch msg.Type {
		case "error":
			return out, errors.New(msg.Message)
		case "update":
			appendACPUpdate(&updates, &chunkText, msg.Update)
		case "permission":
			out.permCount++
			optID := ""
			for _, o := range msg.Options {
				if o.Kind == "allow_once" || o.Kind == "allow_always" {
					optID = o.OptionID
					break
				}
			}
			if optID == "" && len(msg.Options) > 0 {
				optID = msg.Options[0].OptionID
			}
			if err := wsWriteJSON(ctx, ws, map[string]any{
				"type":      "permission",
				"id":        sessID,
				"requestId": msg.RequestID,
				"optionId":  optID,
			}); err != nil {
				return out, err
			}
		case "turn":
			if msg.Busy != nil && !*msg.Busy {
				out.status = msg.Status
				out.stopReason = msg.StopReason
				out.joined = updates.String()
				out.text = chunkText.String()
				if msg.Error != "" {
					return out, errors.New(msg.Error)
				}
				return out, nil
			}
		}
	}
}

func acpAttach(ctx context.Context, ws *websocket.Conn, sessID string) (string, error) {
	if err := wsWriteJSON(ctx, ws, map[string]any{"type": "session.attach", "id": sessID}); err != nil {
		return "", err
	}
	var updates, chunkText strings.Builder
	attached := false
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		wait := 5 * time.Second
		if attached {
			wait = 400 * time.Millisecond
		}
		rCtx, cancel := context.WithTimeout(ctx, wait)
		var msg struct {
			Type    string          `json:"type"`
			ID      string          `json:"id"`
			Message string          `json:"message"`
			Update  json.RawMessage `json:"update"`
		}
		err := wsReadJSON(rCtx, ws, &msg)
		cancel()
		if err != nil {
			if attached && updates.Len() > 0 {
				return updates.String() + "\n" + chunkText.String(), nil
			}
			return "", err
		}
		switch msg.Type {
		case "error":
			return "", errors.New(msg.Message)
		case "session":
			attached = true
		case "update":
			appendACPUpdate(&updates, &chunkText, msg.Update)
		}
	}
	return updates.String() + "\n" + chunkText.String(), nil
}

func (s *devSession) dialDesktopControl(ctx context.Context) (*websocket.Conn, error) {
	ws, _, err := websocket.Dial(ctx, devWSURL+"/desktop/ws?control=1", &websocket.DialOptions{
		HTTPClient:   s.wsClient,
		Subprotocols: []string{"binary"},
	})
	if err != nil {
		return nil, err
	}
	rawConn := websocket.NetConn(ctx, ws, websocket.MessageBinary)
	r := bufio.NewReader(rawConn)
	ver := make([]byte, 12)
	if _, err := io.ReadFull(r, ver); err != nil {
		ws.Close(websocket.StatusNormalClosure, "")
		return nil, fmt.Errorf("rfb server version: %w", err)
	}
	if _, err := rawConn.Write([]byte("RFB 003.008\n")); err != nil {
		ws.Close(websocket.StatusNormalClosure, "")
		return nil, err
	}
	n, err := r.ReadByte()
	if err != nil || n == 0 {
		ws.Close(websocket.StatusNormalClosure, "")
		return nil, fmt.Errorf("rfb security types: n=%d err=%w", n, err)
	}
	types := make([]byte, n)
	if _, err := io.ReadFull(r, types); err != nil {
		ws.Close(websocket.StatusNormalClosure, "")
		return nil, err
	}
	if _, err := rawConn.Write([]byte{1}); err != nil {
		ws.Close(websocket.StatusNormalClosure, "")
		return nil, err
	}
	secRes := make([]byte, 4)
	if _, err := io.ReadFull(r, secRes); err != nil || binary.BigEndian.Uint32(secRes) != 0 {
		ws.Close(websocket.StatusNormalClosure, "")
		return nil, fmt.Errorf("rfb security result err=%w", err)
	}
	if _, err := rawConn.Write([]byte{1}); err != nil {
		ws.Close(websocket.StatusNormalClosure, "")
		return nil, err
	}
	return ws, nil
}
