package portal

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"

	"loftbox/internal/shared/addr"
	"loftbox/internal/shared/secret"
	"loftbox/internal/shared/tenant"
)

type Units interface {
	Start(ctx context.Context, unit string) error
	Stop(ctx context.Context, unit string) error
	Active(ctx context.Context, unit string) (bool, error)
}

type Systemctl struct{}

func (Systemctl) run(ctx context.Context, args ...string) error {
	out, err := exec.CommandContext(ctx, "systemctl", args...).CombinedOutput()
	if err != nil {
		return fmt.Errorf("systemctl %s: %w: %s", strings.Join(args, " "), err, strings.TrimSpace(string(out)))
	}
	return nil
}

func (s Systemctl) Start(ctx context.Context, unit string) error {
	return s.run(ctx, "start", "--no-block", unit)
}

func (s Systemctl) Stop(ctx context.Context, unit string) error { return s.run(ctx, "stop", unit) }

func (Systemctl) Active(ctx context.Context, unit string) (bool, error) {
	out, err := exec.CommandContext(ctx, "systemctl", "is-active", unit).Output()
	state := strings.TrimSpace(string(out))
	var exit *exec.ExitError
	if err != nil && !errors.As(err, &exit) {
		return false, fmt.Errorf("systemctl is-active %s: %w", unit, err)
	}
	return state == "active" || state == "activating" || state == "reloading" || state == "deactivating", nil
}

type Imager interface {
	Create(ctx context.Context, path string, mib int) error
}

type Mkfs struct{}

func (Mkfs) Create(ctx context.Context, path string, mib int) error {
	tmp := path + ".new"
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o660)
	if err != nil {
		return fmt.Errorf("create %s: %w", tmp, err)
	}
	if err := f.Chmod(0o660); err != nil {
		f.Close()
		os.Remove(tmp)
		return fmt.Errorf("chmod %s: %w", tmp, err)
	}
	if err := f.Truncate(int64(mib) << 20); err != nil {
		f.Close()
		os.Remove(tmp)
		return fmt.Errorf("size %s: %w", tmp, err)
	}
	if err := f.Close(); err != nil {
		return fmt.Errorf("close %s: %w", tmp, err)
	}
	if out, err := exec.CommandContext(ctx, "mkfs.ext4", "-q", "-F", "-L", "loft-state", "-E", "root_owner=0:0", tmp).CombinedOutput(); err != nil {
		os.Remove(tmp)
		return fmt.Errorf("mkfs.ext4 %s: %w: %s", tmp, err, strings.TrimSpace(string(out)))
	}
	if err := os.Rename(tmp, path); err != nil {
		return fmt.Errorf("install %s: %w", path, err)
	}
	return nil
}

type layout struct{ root string }

func (l layout) tenantDir(id tenant.ID) string { return filepath.Join(l.root, "tenants", string(id)) }

func (l layout) tenantImage(id tenant.ID) string { return filepath.Join(l.tenantDir(id), "state.img") }

func (l layout) slotDir(s addr.Slot) string {
	return filepath.Join(l.root, "slots", strconv.Itoa(int(s)))
}

func (l layout) slotConfig(s addr.Slot) string { return filepath.Join(l.slotDir(s), "config") }

func (l layout) slotPolicy(s addr.Slot) string { return filepath.Join(l.slotDir(s), "policy.json") }

func slotGroup(s addr.Slot) string { return "loftbox-slot-" + strconv.Itoa(int(s)) }

type SlotGIDs interface {
	GID(s addr.Slot) (int, error)
}

type etcSlotGIDs struct{}

func (etcSlotGIDs) GID(s addr.Slot) (int, error) {
	g, err := user.LookupGroup(slotGroup(s))
	if err != nil {
		return 0, fmt.Errorf("slot %d group %s: %w", int(s), slotGroup(s), err)
	}
	gid, err := strconv.Atoi(g.Gid)
	if err != nil {
		return 0, fmt.Errorf("slot %d group %s gid %q: %w", int(s), slotGroup(s), g.Gid, err)
	}
	return gid, nil
}

func (l layout) checkSlotShare(s addr.Slot, gid int) error {
	path := l.slotConfig(s)
	info, err := os.Lstat(path)
	if err != nil {
		return fmt.Errorf("slot %d share: %w", int(s), err)
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return fmt.Errorf("slot %d share %s: no ownership to check", int(s), path)
	}
	if !info.IsDir() || info.Mode().Perm() != 0o770 || int(st.Gid) != gid {
		return fmt.Errorf("slot %d share %s is %v with gid %d, but it must be a directory 0770 owned by group %s, which systemd-tmpfiles creates for every slot in services.loftbox.capacity", int(s), path, info.Mode(), st.Gid, slotGroup(s))
	}
	return nil
}

func (l layout) checkShareFiles(s addr.Slot, gid int) error {
	dir := l.slotConfig(s)
	for _, name := range []string{"identity.json", "models.json", "agents.json", "gateway.env", "loftd.key"} {
		path := filepath.Join(dir, name)
		info, err := os.Lstat(path)
		if err != nil {
			return fmt.Errorf("slot %d share file: %w", int(s), err)
		}
		st, ok := info.Sys().(*syscall.Stat_t)
		if !ok || int(st.Gid) != gid {
			return fmt.Errorf("slot %d share file %s is not in group %s: the share lost its setgid bit, so systemd-tmpfiles has not recreated %s since the last NixOS switch", int(s), path, slotGroup(s), dir)
		}
	}
	return nil
}

func (l layout) ensureTenant(ctx context.Context, id tenant.ID, img Imager, mib int) error {
	if err := os.MkdirAll(l.tenantDir(id), 0o750); err != nil {
		return fmt.Errorf("tenant dir: %w", err)
	}
	if _, err := os.Stat(l.tenantImage(id)); errors.Is(err, os.ErrNotExist) {
		return img.Create(ctx, l.tenantImage(id), mib)
	} else if err != nil {
		return fmt.Errorf("stat image: %w", err)
	}
	return nil
}

type identityFile struct {
	Tenant tenant.ID `json:"tenant"`
	Email  string    `json:"email"`
	Name   string    `json:"name"`
	Role   Role      `json:"role"`
	Portal string    `json:"portal"`
	Slot   int       `json:"slot"`
}

type resolvedAgent struct {
	Name        string
	Label       string
	SignIn      SignInMode
	SignInHosts []string
	Token       secret.Value
}

func writeAtomic(path string, perm os.FileMode, write func(f *os.File) error) error {
	tmp := path + ".tmp"
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, perm)
	if err != nil {
		return fmt.Errorf("create %s: %w", tmp, err)
	}
	if err := write(f); err != nil {
		f.Close()
		return fmt.Errorf("write %s: %w", tmp, err)
	}
	if err := f.Close(); err != nil {
		return fmt.Errorf("close %s: %w", tmp, err)
	}
	if err := os.Rename(tmp, path); err != nil {
		return fmt.Errorf("install %s: %w", path, err)
	}
	return nil
}

func writeAgentsJSON(w io.Writer, defaultAgent string, terminalToken secret.Value, agents []resolvedAgent) error {
	var b bytes.Buffer
	writeStr := func(s string) {
		raw, _ := json.Marshal(s)
		b.Write(raw)
	}
	b.WriteString(`{"defaultAgent":`)
	writeStr(defaultAgent)
	b.WriteString(`,"terminal":{"egressToken":`)
	if err := terminalToken.WriteJSONString(&b); err != nil {
		return err
	}
	b.WriteString(`},"agents":[`)
	for i, a := range agents {
		if i > 0 {
			b.WriteByte(',')
		}
		hosts := a.SignInHosts
		if hosts == nil {
			hosts = []string{}
		}
		hostsJSON, err := json.Marshal(hosts)
		if err != nil {
			return err
		}
		b.WriteString(`{"name":`)
		writeStr(a.Name)
		b.WriteString(`,"label":`)
		writeStr(a.Label)
		b.WriteString(`,"signIn":`)
		writeStr(string(a.SignIn))
		b.WriteString(`,"signInHosts":`)
		b.Write(hostsJSON)
		b.WriteString(`,"egressToken":`)
		if err := a.Token.WriteJSONString(&b); err != nil {
			return err
		}
		b.WriteByte('}')
	}
	b.WriteString("]}\n")
	_, err := w.Write(b.Bytes())
	return err
}

type slotPolicy struct {
	Tenant       tenant.ID         `json:"tenant"`
	DefaultAgent string            `json:"defaultAgent"`
	Agents       []slotPolicyAgent `json:"agents"`
}

type slotPolicyAgent struct {
	Name        string     `json:"name"`
	SignIn      SignInMode `json:"signIn"`
	SignInHosts []string   `json:"signInHosts"`
}

func newSlotPolicy(t Tenant, defaultAgent string, agents []resolvedAgent) slotPolicy {
	p := slotPolicy{Tenant: t.ID, DefaultAgent: defaultAgent, Agents: make([]slotPolicyAgent, 0, len(agents))}
	for _, a := range agents {
		hosts := a.SignInHosts
		if hosts == nil {
			hosts = []string{}
		}
		p.Agents = append(p.Agents, slotPolicyAgent{Name: a.Name, SignIn: a.SignIn, SignInHosts: hosts})
	}
	return p
}

func (l layout) writeConfig(t Tenant, s addr.Slot, portalURL string, gatewayKey, loftdKey, terminalToken secret.Value, models []byte, defaultAgent string, agents []resolvedAgent) error {
	dir := l.slotConfig(s)
	if err := os.MkdirAll(l.slotDir(s), 0o750); err != nil {
		return fmt.Errorf("slot dir: %w", err)
	}
	ident, err := json.Marshal(identityFile{Tenant: t.ID, Email: t.Email, Name: t.Name, Role: t.Role, Portal: portalURL, Slot: int(s)})
	if err != nil {
		return fmt.Errorf("encode identity: %w", err)
	}
	policy, err := json.Marshal(newSlotPolicy(t, defaultAgent, agents))
	if err != nil {
		return fmt.Errorf("encode slot policy: %w", err)
	}
	files := []struct {
		name  string
		write func(f *os.File) error
	}{
		{"identity.json", func(f *os.File) error { _, err := f.Write(append(ident, '\n')); return err }},
		{"models.json", func(f *os.File) error { _, err := f.Write(models); return err }},
		{"agents.json", func(f *os.File) error {
			return writeAgentsJSON(f, defaultAgent, terminalToken, agents)
		}},
		{"gateway.env", func(f *os.File) error {
			if _, err := f.WriteString("LOFT_GATEWAY_KEY="); err != nil {
				return err
			}
			if _, err := gatewayKey.WriteTo(f); err != nil {
				return err
			}
			_, err := f.WriteString("\n")
			return err
		}},
		{"loftd.key", func(f *os.File) error {
			if _, err := loftdKey.WriteTo(f); err != nil {
				return err
			}
			_, err := f.WriteString("\n")
			return err
		}},
	}
	for _, file := range files {
		if err := writeAtomic(filepath.Join(dir, file.name), 0o640, file.write); err != nil {
			return err
		}
	}
	return writeAtomic(l.slotPolicy(s), 0o640, func(f *os.File) error {
		_, err := f.Write(append(policy, '\n'))
		return err
	})
}

func (l layout) link(s addr.Slot, id tenant.ID) error {
	rel := filepath.Join("..", "..", "tenants", string(id))
	if err := os.Symlink(filepath.Join(rel, "state.img"), filepath.Join(l.slotDir(s), "state.img")); err != nil {
		return fmt.Errorf("link state: %w", err)
	}
	return nil
}

func (l layout) clearSlotShare(s addr.Slot) error {
	path := l.slotConfig(s)
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("stat slot %d share: %w", int(s), err)
	}
	if info.Mode()&os.ModeSymlink != 0 {
		if err := os.Remove(path); err != nil {
			return fmt.Errorf("remove slot %d share link: %w", int(s), err)
		}
		return nil
	}
	entries, err := os.ReadDir(path)
	if err != nil {
		return fmt.Errorf("read slot %d share: %w", int(s), err)
	}
	var errs []error
	for _, entry := range entries {
		if err := os.RemoveAll(filepath.Join(path, entry.Name())); err != nil {
			errs = append(errs, fmt.Errorf("clear slot %d share %s: %w", int(s), entry.Name(), err))
		}
	}
	return errors.Join(errs...)
}

func (l layout) unlink(s addr.Slot) error {
	var errs []error
	for _, path := range []string{filepath.Join(l.slotDir(s), "state.img"), l.slotPolicy(s)} {
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			errs = append(errs, fmt.Errorf("unlink slot %d %s: %w", int(s), filepath.Base(path), err))
		}
	}
	errs = append(errs, l.clearSlotShare(s))
	return errors.Join(errs...)
}

func (l layout) boundTenant(s addr.Slot) (tenant.ID, bool) {
	data, err := os.ReadFile(l.slotPolicy(s))
	if err != nil {
		return "", false
	}
	var policy slotPolicy
	if json.Unmarshal(data, &policy) != nil {
		return "", false
	}
	id, err := tenant.Parse(string(policy.Tenant))
	if err != nil {
		return "", false
	}
	return id, true
}

func (l layout) loftdKey(s addr.Slot) (secret.Value, error) {
	return secret.ReadFile(filepath.Join(l.slotConfig(s), "loftd.key"))
}

func (l layout) removeTenant(id tenant.ID) error {
	if err := os.RemoveAll(l.tenantDir(id)); err != nil {
		return fmt.Errorf("remove tenant data: %w", err)
	}
	return nil
}
