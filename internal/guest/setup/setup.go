package setup

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"

	"loftbox/internal/shared/addr"
	"loftbox/internal/shared/secret"
	"loftbox/internal/shared/tenant"
)

type Paths struct {
	Config     string
	Run        string
	State      string
	NetClass   string
	Hosts      string
	NetworkDir string
}

func DefaultPaths() Paths {
	return Paths{Config: "/etc/loft", Run: "/run/loft", State: "/var/lib/loft", NetClass: "/sys/class/net", Hosts: "/etc/hosts", NetworkDir: "/run/systemd/network"}
}

type Ops struct {
	Chown func(path, user, group string) error
	Chmod func(path string, mode fs.FileMode) error
}

func SystemOps() Ops {
	return Ops{Chown: Chown, Chmod: os.Chmod}
}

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
	Slot   int       `json:"slot"`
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

func install(f file, ops Ops) error {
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
	if err := ops.Chmod(tmp, f.perm); err != nil {
		return fmt.Errorf("chmod %s: %w", f.path, err)
	}
	if err := ops.Chown(tmp, f.owner, f.grp); err != nil {
		return fmt.Errorf("chown %s: %w", f.path, err)
	}
	if err := os.Rename(tmp, f.path); err != nil {
		return fmt.Errorf("install %s: %w", f.path, err)
	}
	return nil
}

func Run(p Paths, ops Ops) error {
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
	if !json.Valid(models) {
		return errors.New("models.json is not valid JSON")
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
		{filepath.Join(p.State, "workspace"), 0o770 | fs.ModeSetgid, "loft", "loftws"},
		{filepath.Join(p.State, "agent"), 0o700, "loft", "loft"},
		{p.NetworkDir, 0o755, "root", "root"},
	} {
		if err := os.MkdirAll(dir.path, dir.perm.Perm()); err != nil {
			return fmt.Errorf("mkdir %s: %w", dir.path, err)
		}
		if err := ops.Chmod(dir.path, dir.perm); err != nil {
			return fmt.Errorf("chmod %s: %w", dir.path, err)
		}
		if err := ops.Chown(dir.path, dir.owner, dir.grp); err != nil {
			return fmt.Errorf("chown %s: %w", dir.path, err)
		}
	}
	gw := slot.HostIP().String()
	agentEnv := func(w io.Writer) error {
		if _, err := io.WriteString(w, "LOFT_GATEWAY_URL=http://gateway.internal\nLOFT_GATEWAY_KEY="); err != nil {
			return err
		}
		if _, err := key.WriteTo(w); err != nil {
			return err
		}
		_, err := io.WriteString(w, "\n"+strings.Join([]string{
			"LOFT_MODELS_FILE=" + filepath.Join(p.Run, "models.json"),
			"LOFT_COMPUTER_CUA_URL=" + addr.Loopback(addr.CuaGatePort).URL(),
			"LOFT_WORKSPACE=" + filepath.Join(p.State, "workspace"),
			"LOFT_STATE=" + filepath.Join(p.State, "agent"),
			"HTTP_PROXY=http://gateway.internal:3128", "HTTPS_PROXY=http://gateway.internal:3128",
			"http_proxy=http://gateway.internal:3128", "https_proxy=http://gateway.internal:3128",
			"NO_PROXY=localhost,127.0.0.1,gateway.internal", "no_proxy=localhost,127.0.0.1,gateway.internal",
		}, "\n")+"\n")
		return err
	}
	files := []file{
		{filepath.Join(p.Run, "agent.env"), 0o600, "loft", "loft", agentEnv},
		{filepath.Join(p.Run, "models.json"), 0o640, "root", "loft", func(w io.Writer) error { _, err := w.Write(models); return err }},
		{filepath.Join(p.Run, "identity.json"), 0o644, "root", "root", func(w io.Writer) error { _, err := w.Write(append(identity, '\n')); return err }},
		{filepath.Join(p.Run, "loftd.key"), 0o400, "loftd", "loftd", func(w io.Writer) error { _, err := loftdKey.WriteTo(w); return err }},
		{filepath.Join(p.Run, "xauthority"), 0o400, "computer", "computer", xauthority},
		{p.Hosts, 0o644, "root", "root", text("127.0.0.1 localhost\n::1 localhost\n" + gw + " gateway.internal\n")},
		{filepath.Join(p.NetworkDir, "10-loft-tap.network"), 0o644, "root", "root", text(fmt.Sprintf(
			"[Match]\nMACAddress=%s\n\n[Network]\nAddress=%s/24\nGateway=%s\nDNS=\nLinkLocalAddressing=no\nIPv6AcceptRA=no\n",
			slot.MAC(), slot.GuestIP(), gw))},
	}
	for _, f := range files {
		if err := install(f, ops); err != nil {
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
	return ops.Chown(actions, "loftd", "loftd")
}

type Loftd struct {
	Identity Identity
	Key      secret.Value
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
	return Loftd{Identity: id, Key: key}, nil
}
