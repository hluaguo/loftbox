package setup

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/user"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"loftbox/internal/shared/addr"
	"loftbox/internal/shared/secret"
	"loftbox/internal/shared/tenant"
)

type Paths struct {
	Config      string
	GuestAgents string
	Run         string
	State       string
	NetClass    string
	Hosts       string
	NetworkDir  string
}

func DefaultPaths() Paths {
	return Paths{
		Config:      "/etc/loft",
		GuestAgents: "/etc/loft-guest/agents.json",
		Run:         "/run/loft",
		State:       "/var/lib/loft",
		NetClass:    "/sys/class/net",
		Hosts:       "/etc/hosts",
		NetworkDir:  "/run/systemd/network",
	}
}

type Owner func(path, user, group string) error

func Chown(path, owner, group string) error {
	u, err := user.Lookup(owner)
	if err != nil {
		return fmt.Errorf("user %s: %w", owner, err)
	}
	g, err := user.LookupGroup(group)
	if err != nil {
		return fmt.Errorf("group %s: %w", group, err)
	}
	uid, _ := strconv.Atoi(u.Uid)
	gid, _ := strconv.Atoi(g.Gid)
	return os.Lchown(path, uid, gid)
}

type Identity struct {
	Tenant tenant.ID `json:"tenant"`
	Email  string    `json:"email"`
	Name   string    `json:"name"`
	Role   string    `json:"role"`
	Portal string    `json:"portal"`
	Slot   int       `json:"slot"`
}

type RuntimeAgent struct {
	Name        string   `json:"name"`
	Label       string   `json:"label"`
	SignIn      string   `json:"signIn"`
	Socket      string   `json:"socket"`
	AuthSocket  string   `json:"authSocket,omitempty"`
	SignInHosts []string `json:"signInHosts,omitempty"`
	VaultID     string   `json:"vaultId,omitempty"`
}

type RuntimeAgents struct {
	DefaultAgent string         `json:"defaultAgent"`
	Agents       []RuntimeAgent `json:"agents"`
}

type tenantAgentsFile struct {
	DefaultAgent string `json:"defaultAgent"`
	Terminal     struct {
		EgressToken string `json:"egressToken"`
	} `json:"terminal"`
	Agents []struct {
		Name        string   `json:"name"`
		Label       string   `json:"label"`
		SignIn      string   `json:"signIn"`
		SignInHosts []string `json:"signInHosts"`
		EgressToken string   `json:"egressToken"`
	} `json:"agents"`
}

type guestAgentsFile struct {
	DefaultAgent string `json:"defaultAgent"`
	Agents       map[string]struct {
		Label   string            `json:"label"`
		Env     map[string]string `json:"env"`
		UserEnv map[string]string `json:"userEnv"`
	} `json:"agents"`
}

func SlotFromNICs(netClass string) (addr.Slot, error) {
	ifaces, err := os.ReadDir(netClass)
	if err != nil {
		return 0, fmt.Errorf("list network interfaces: %w", err)
	}
	var found []addr.Slot
	for _, iface := range ifaces {
		mac, err := os.ReadFile(filepath.Join(netClass, iface.Name(), "address"))
		if err != nil {
			continue
		}
		if s, ok := addr.SlotForMAC(strings.TrimSpace(string(mac))); ok {
			found = append(found, s)
		}
	}
	if len(found) != 1 {
		return 0, fmt.Errorf("want exactly one slot NIC (MAC 02:4c:46:00:xx:xx), found %d", len(found))
	}
	return found[0], nil
}

func readIdentity(path string) (Identity, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return Identity{}, fmt.Errorf("read identity: %w", err)
	}
	var id Identity
	if err := json.Unmarshal(data, &id); err != nil || id.Tenant == "" {
		return Identity{}, fmt.Errorf("identity.json: invalid or missing tenant: %w", err)
	}
	return id, nil
}

func readDefaultModel(models []byte) (string, error) {
	var list []struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(models, &list); err != nil {
		return "", fmt.Errorf("models.json: %w", err)
	}
	if len(list) == 0 {
		return "", nil
	}
	return list[0].ID, nil
}

func readTenantAgents(path string) (tenantAgentsFile, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return tenantAgentsFile{}, fmt.Errorf("read agents.json: %w", err)
	}
	var doc tenantAgentsFile
	if err := json.Unmarshal(data, &doc); err != nil {
		return tenantAgentsFile{}, fmt.Errorf("agents.json: %w", err)
	}
	return doc, nil
}

func readGuestAgents(path string) (guestAgentsFile, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return guestAgentsFile{}, fmt.Errorf("read guest agents: %w", err)
	}
	var doc guestAgentsFile
	if err := json.Unmarshal(data, &doc); err != nil {
		return guestAgentsFile{}, fmt.Errorf("guest agents: %w", err)
	}
	return doc, nil
}

func gatewayKey(path string) (secret.Value, error) {
	f, err := os.Open(path)
	if err != nil {
		return secret.Value{}, fmt.Errorf("open gateway.env: %w", err)
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		if v, ok := bytes.CutPrefix(sc.Bytes(), []byte("LOFT_GATEWAY_KEY=")); ok {
			return secret.Read(bytes.NewReader(v), 4096)
		}
	}
	return secret.Value{}, errors.New("gateway.env has no LOFT_GATEWAY_KEY")
}

type file struct {
	path       string
	perm       fs.FileMode
	owner, grp string
	write      func(w io.Writer) error
}

func text(s string) func(io.Writer) error {
	return func(w io.Writer) error { _, err := io.WriteString(w, s); return err }
}

func install(f file, chown Owner) error {
	tmp := f.path + ".tmp"
	out, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, f.perm)
	if err != nil {
		return fmt.Errorf("create %s: %w", tmp, err)
	}
	if err := f.write(out); err != nil {
		out.Close()
		return fmt.Errorf("write %s: %w", f.path, err)
	}
	if err := out.Close(); err != nil {
		return fmt.Errorf("close %s: %w", f.path, err)
	}
	if err := os.Chmod(tmp, f.perm); err != nil {
		return fmt.Errorf("chmod %s: %w", f.path, err)
	}
	if err := chown(tmp, f.owner, f.grp); err != nil {
		return fmt.Errorf("chown %s: %w", f.path, err)
	}
	if err := os.Rename(tmp, f.path); err != nil {
		return fmt.Errorf("install %s: %w", f.path, err)
	}
	return nil
}

func ensureDir(path string, perm fs.FileMode, owner, grp string, chown Owner) error {
	if err := os.MkdirAll(path, perm.Perm()); err != nil {
		return fmt.Errorf("mkdir %s: %w", path, err)
	}
	if err := chown(path, owner, grp); err != nil {
		return fmt.Errorf("chown %s: %w", path, err)
	}
	err := os.Chmod(path, perm)
	if err != nil && errors.Is(err, fs.ErrPermission) && perm&fs.ModeSetgid != 0 && os.Geteuid() != 0 {
		err = os.Chmod(path, perm.Perm())
	}
	if err != nil {
		return fmt.Errorf("chmod %s: %w", path, err)
	}
	return nil
}

func ensureVaultTarget(path string, chown Owner) error {
	if _, err := os.Stat(path); err == nil {
		return nil
	} else if !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("stat %s: %w", path, err)
	}
	return ensureDir(path, 0o700, "root", "root", chown)
}

func writeEnvLine(w io.Writer, name, value string) error {
	if strings.ContainsAny(name, "=\n\r") || strings.ContainsAny(value, "\n\r") {
		return fmt.Errorf("invalid env variable %q", name)
	}
	_, err := io.WriteString(w, name+"="+value+"\n")
	return err
}

func writeGatewayEnvLines(w io.Writer, gwKey secret.Value, defaultModel string) error {
	if _, err := io.WriteString(w, "LOFT_GATEWAY_URL=http://gateway.internal\nLOFT_GATEWAY_KEY="); err != nil {
		return err
	}
	if _, err := gwKey.WriteTo(w); err != nil {
		return err
	}
	if _, err := io.WriteString(w, "\n"); err != nil {
		return err
	}
	return writeEnvLine(w, "LOFT_DEFAULT_MODEL", defaultModel)
}

func writeProxyEnvLines(w io.Writer, ident string, tok secret.Value) error {
	if strings.ContainsAny(ident, ":@\n\r") {
		return fmt.Errorf("invalid proxy identity %q", ident)
	}
	for _, key := range []string{"HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"} {
		if _, err := io.WriteString(w, key+"=http://"+ident+":"); err != nil {
			return err
		}
		if _, err := tok.WriteTo(w); err != nil {
			return err
		}
		if _, err := io.WriteString(w, "@gateway.internal:3128\n"); err != nil {
			return err
		}
	}
	for _, key := range []string{"NO_PROXY", "no_proxy"} {
		if err := writeEnvLine(w, key, "localhost,127.0.0.1,gateway.internal"); err != nil {
			return err
		}
	}
	return nil
}

func reconcileVaults(dir string, keep map[string]struct{}) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return fmt.Errorf("list vaults: %w", err)
	}
	for _, entry := range entries {
		name, ok := strings.CutSuffix(entry.Name(), ".luks")
		if !ok || entry.IsDir() {
			continue
		}
		if _, ok := keep[name]; ok {
			continue
		}
		path := filepath.Join(dir, entry.Name())
		if err := os.Remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return fmt.Errorf("remove vault %s: %w", path, err)
		}
	}
	return nil
}

func agentEnv(signIn string, env, userEnv map[string]string) map[string]string {
	if signIn == "gateway" {
		return env
	}
	src := env
	if userEnv != nil {
		src = userEnv
	}
	out := make(map[string]string, len(src))
	for k, v := range src {
		if !referencesGateway(v) {
			out[k] = v
		}
	}
	return out
}

func referencesGateway(tmpl string) bool {
	return strings.Contains(tmpl, "${LOFT_GATEWAY_URL}") ||
		strings.Contains(tmpl, "${LOFT_GATEWAY_KEY}") ||
		strings.Contains(tmpl, "${LOFT_DEFAULT_MODEL}")
}

func writeExpandedEnv(w io.Writer, name, tmpl string, gwKey secret.Value, defaultModel string) error {
	if strings.ContainsAny(name, "=\n\r") || strings.ContainsAny(tmpl, "\n\r") {
		return fmt.Errorf("invalid env variable %q", name)
	}
	expanded := strings.ReplaceAll(tmpl, "${LOFT_GATEWAY_URL}", "http://gateway.internal")
	expanded = strings.ReplaceAll(expanded, "${LOFT_DEFAULT_MODEL}", defaultModel)
	if _, err := io.WriteString(w, name+"="); err != nil {
		return err
	}
	const keyVar = "${LOFT_GATEWAY_KEY}"
	for {
		before, after, found := strings.Cut(expanded, keyVar)
		if _, err := io.WriteString(w, before); err != nil {
			return err
		}
		if !found {
			break
		}
		if _, err := gwKey.WriteTo(w); err != nil {
			return err
		}
		expanded = after
	}
	_, err := io.WriteString(w, "\n")
	return err
}

func Run(p Paths, chown Owner) error {
	slot, err := SlotFromNICs(p.NetClass)
	if err != nil {
		return err
	}
	id, err := readIdentity(filepath.Join(p.Config, "identity.json"))
	if err != nil {
		return err
	}
	if id.Slot != int(slot) {
		return fmt.Errorf("config share is for slot %d but this guest is slot %d", id.Slot, int(slot))
	}
	key, err := gatewayKey(filepath.Join(p.Config, "gateway.env"))
	if err != nil {
		return err
	}
	loftdKey, err := secret.ReadFile(filepath.Join(p.Config, "loftd.key"))
	if err != nil {
		return err
	}
	models, err := os.ReadFile(filepath.Join(p.Config, "models.json"))
	if err != nil {
		return fmt.Errorf("read models.json: %w", err)
	}
	defaultModel, err := readDefaultModel(models)
	if err != nil {
		return err
	}
	tenantAgents, err := readTenantAgents(filepath.Join(p.Config, "agents.json"))
	if err != nil {
		return err
	}
	guestAgents, err := readGuestAgents(p.GuestAgents)
	if err != nil {
		return err
	}
	identity, err := json.Marshal(id)
	if err != nil {
		return fmt.Errorf("encode identity: %w", err)
	}
	for _, dir := range []struct {
		path       string
		perm       fs.FileMode
		owner, grp string
	}{
		{p.Run, 0o755, "root", "root"},
		{filepath.Join(p.Run, "agents"), 0o755, "root", "root"},
		{filepath.Join(p.Run, "auth"), 0o755, "root", "root"},
		{filepath.Join(p.Run, "vault"), 0o755, "root", "root"},
		{filepath.Join(p.State, "workspace"), 0o2770 | fs.ModeSetgid, "loft", "loftws"},
		{filepath.Join(p.State, "sessions"), 0o700, "loftd", "loftd"},
		{filepath.Join(p.State, "agents"), 0o755, "root", "root"},
		{filepath.Join(p.State, "vault"), 0o711, "root", "root"},
		{filepath.Join(p.State, "terminal"), 0o700, "loft", "loft"},
		{p.NetworkDir, 0o755, "root", "root"},
	} {
		if err := ensureDir(dir.path, dir.perm, dir.owner, dir.grp, chown); err != nil {
			return err
		}
	}

	gw := slot.HostIP().String()
	runtimeAgents := RuntimeAgents{DefaultAgent: tenantAgents.DefaultAgent, Agents: []RuntimeAgent{}}
	vaultKeep := make(map[string]struct{}, len(tenantAgents.Agents))
	files := []file{
		{filepath.Join(p.Run, "models.json"), 0o640, "root", "loftws", func(w io.Writer) error { _, err := w.Write(models); return err }},
		{filepath.Join(p.Run, "identity.json"), 0o644, "root", "root", func(w io.Writer) error { _, err := w.Write(append(identity, '\n')); return err }},
		{filepath.Join(p.Run, "loftd.key"), 0o400, "loftd", "loftd", func(w io.Writer) error { _, err := loftdKey.WriteTo(w); return err }},
		{filepath.Join(p.Run, "xauthority"), 0o400, "computer", "computer", xauthority},
		{p.Hosts, 0o644, "root", "root", text("127.0.0.1 localhost\n::1 localhost\n" + gw + " gateway.internal\n")},
		{filepath.Join(p.NetworkDir, "10-loft-tap.network"), 0o644, "root", "root", text(fmt.Sprintf(
			"[Match]\nMACAddress=%s\n\n[Network]\nAddress=%s/24\nGateway=%s\nDNS=\nLinkLocalAddressing=no\nIPv6AcceptRA=no\n",
			slot.MAC(), slot.GuestIP(), gw))},
	}

	termTok, err := secret.Read(strings.NewReader(tenantAgents.Terminal.EgressToken), 4096)
	if err != nil {
		return fmt.Errorf("terminal egress token: %w", err)
	}
	files = append(files, file{
		path:  filepath.Join(p.Run, "terminal.env"),
		perm:  0o600,
		owner: "loft",
		grp:   "loft",
		write: func(w io.Writer) error {
			if err := writeGatewayEnvLines(w, key, defaultModel); err != nil {
				return err
			}
			for _, kv := range [][2]string{
				{"HOME", filepath.Join(p.State, "terminal")},
				{"LOFT_MODELS_FILE", filepath.Join(p.Run, "models.json")},
				{"LOFT_WORKSPACE", filepath.Join(p.State, "workspace")},
			} {
				if err := writeEnvLine(w, kv[0], kv[1]); err != nil {
					return err
				}
			}
			return writeProxyEnvLines(w, "terminal", termTok)
		},
	})

	for _, a := range tenantAgents.Agents {
		if a.SignIn == "user" {
			vaultKeep[a.Name] = struct{}{}
		}
		spec, installed := guestAgents.Agents[a.Name]
		if !installed {
			continue
		}
		tok, err := secret.Read(strings.NewReader(a.EgressToken), 4096)
		if err != nil {
			return fmt.Errorf("agent %s egress token: %w", a.Name, err)
		}
		agentUser := "agent-" + a.Name
		homeDir := filepath.Join(p.State, "agents", a.Name)
		if err := ensureDir(homeDir, 0o700, agentUser, agentUser, chown); err != nil {
			return err
		}
		label := a.Label
		if label == "" {
			label = spec.Label
		}
		ra := RuntimeAgent{
			Name:   a.Name,
			Label:  label,
			SignIn: a.SignIn,
			Socket: filepath.Join(p.Run, "agents", a.Name+".sock"),
		}
		if a.SignIn == "user" {
			ra.AuthSocket = filepath.Join(p.Run, "auth", a.Name+".sock")
			ra.SignInHosts = a.SignInHosts
			ra.VaultID = vaultID(id.Tenant, a.Name)
			homeDir = filepath.Join(p.Run, "vault", a.Name)
			if err := ensureVaultTarget(homeDir, chown); err != nil {
				return err
			}
		}
		runtimeAgents.Agents = append(runtimeAgents.Agents, ra)
		agentName := a.Name
		signIn := a.SignIn
		extraEnv := agentEnv(signIn, spec.Env, spec.UserEnv)
		files = append(files, file{
			path:  filepath.Join(p.Run, "agents", agentName+".env"),
			perm:  0o600,
			owner: agentUser,
			grp:   agentUser,
			write: func(w io.Writer) error {
				if signIn == "gateway" {
					if err := writeGatewayEnvLines(w, key, defaultModel); err != nil {
						return err
					}
				}
				for _, kv := range [][2]string{
					{"HOME", homeDir},
					{"LOFT_MODELS_FILE", filepath.Join(p.Run, "models.json")},
					{"LOFT_WORKSPACE", filepath.Join(p.State, "workspace")},
				} {
					if err := writeEnvLine(w, kv[0], kv[1]); err != nil {
						return err
					}
				}
				if err := writeProxyEnvLines(w, agentName, tok); err != nil {
					return err
				}
				keys := make([]string, 0, len(extraEnv))
				for k := range extraEnv {
					keys = append(keys, k)
				}
				slices.Sort(keys)
				for _, k := range keys {
					if err := writeExpandedEnv(w, k, extraEnv[k], key, defaultModel); err != nil {
						return err
					}
				}
				return nil
			},
		})
	}
	if err := reconcileVaults(filepath.Join(p.State, "vault"), vaultKeep); err != nil {
		return err
	}
	if !slices.ContainsFunc(runtimeAgents.Agents, func(a RuntimeAgent) bool { return a.Name == runtimeAgents.DefaultAgent }) {
		if len(runtimeAgents.Agents) > 0 {
			runtimeAgents.DefaultAgent = runtimeAgents.Agents[0].Name
		} else {
			runtimeAgents.DefaultAgent = ""
		}
	}
	runtimeAgentsBytes, err := json.Marshal(runtimeAgents)
	if err != nil {
		return fmt.Errorf("encode runtime agents: %w", err)
	}
	files = append(files, file{
		path:  filepath.Join(p.Run, "agents.json"),
		perm:  0o640,
		owner: "root",
		grp:   "loftd",
		write: text(string(runtimeAgentsBytes) + "\n"),
	})

	for _, f := range files {
		if err := install(f, chown); err != nil {
			return err
		}
	}
	actions := filepath.Join(p.State, "actions.jsonl")
	af, err := os.OpenFile(actions, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o640)
	if err != nil {
		return fmt.Errorf("actions log: %w", err)
	}
	if err := af.Close(); err != nil {
		return fmt.Errorf("actions log: %w", err)
	}
	return chown(actions, "loftd", "loftd")
}

func vaultID(t tenant.ID, agent string) string {
	sum := sha256.Sum256([]byte(string(t) + "\x00" + agent))
	return hex.EncodeToString(sum[:16])
}

type Loftd struct {
	Identity Identity
	Key      secret.Value
	Agents   RuntimeAgents
}

func LoadLoftd(run string) (Loftd, error) {
	id, err := readIdentity(filepath.Join(run, "identity.json"))
	if err != nil {
		return Loftd{}, err
	}
	key, err := secret.ReadFile(filepath.Join(run, "loftd.key"))
	if err != nil {
		return Loftd{}, err
	}
	rawAgents, err := os.ReadFile(filepath.Join(run, "agents.json"))
	if err != nil {
		return Loftd{}, fmt.Errorf("read agents.json: %w", err)
	}
	var agents RuntimeAgents
	if err := json.Unmarshal(rawAgents, &agents); err != nil {
		return Loftd{}, fmt.Errorf("agents.json: %w", err)
	}
	return Loftd{Identity: id, Key: key, Agents: agents}, nil
}
