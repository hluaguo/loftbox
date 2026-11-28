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
	"path/filepath"
	"strconv"
	"strings"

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

func (l layout) tenantConfig(id tenant.ID) string { return filepath.Join(l.tenantDir(id), "config") }

func (l layout) tenantImage(id tenant.ID) string { return filepath.Join(l.tenantDir(id), "state.img") }

func (l layout) slotDir(s addr.Slot) string {
	return filepath.Join(l.root, "slots", strconv.Itoa(int(s)))
}

func (l layout) ensureTenant(ctx context.Context, id tenant.ID, img Imager, mib int) error {
	if err := os.MkdirAll(l.tenantConfig(id), 0o750); err != nil {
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

func (l layout) writeConfig(t Tenant, s addr.Slot, gatewayKey, loftdKey, terminalToken secret.Value, models []byte, defaultAgent string, agents []resolvedAgent) error {
	dir := l.tenantConfig(t.ID)
	ident, err := json.Marshal(identityFile{Tenant: t.ID, Email: t.Email, Name: t.Name, Slot: int(s)})
	if err != nil {
		return fmt.Errorf("encode identity: %w", err)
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
	return nil
}

func (l layout) link(s addr.Slot, id tenant.ID) error {
	dir := l.slotDir(s)
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return fmt.Errorf("slot dir: %w", err)
	}
	if err := l.unlink(s); err != nil {
		return err
	}
	rel := filepath.Join("..", "..", "tenants", string(id))
	if err := os.Symlink(filepath.Join(rel, "state.img"), filepath.Join(dir, "state.img")); err != nil {
		return fmt.Errorf("link state: %w", err)
	}
	if err := os.Symlink(filepath.Join(rel, "config"), filepath.Join(dir, "config")); err != nil {
		return fmt.Errorf("link config: %w", err)
	}
	return nil
}

func (l layout) unlink(s addr.Slot) error {
	for _, name := range []string{"state.img", "config"} {
		if err := os.Remove(filepath.Join(l.slotDir(s), name)); err != nil && !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("unlink slot %d %s: %w", int(s), name, err)
		}
	}
	return nil
}

func (l layout) boundTenant(s addr.Slot) (tenant.ID, bool) {
	target, err := os.Readlink(filepath.Join(l.slotDir(s), "config"))
	if err != nil {
		return "", false
	}
	id, err := tenant.Parse(filepath.Base(filepath.Dir(target)))
	return id, err == nil
}

func (l layout) stripTenantSecrets(id tenant.ID) error {
	var errs []error
	for _, name := range []string{"gateway.env", "loftd.key"} {
		if err := os.Remove(filepath.Join(l.tenantConfig(id), name)); err != nil && !errors.Is(err, os.ErrNotExist) {
			errs = append(errs, fmt.Errorf("remove %s of %s: %w", name, id, err))
		}
	}
	return errors.Join(errs...)
}

func (l layout) loftdKey(id tenant.ID) (secret.Value, error) {
	return secret.ReadFile(filepath.Join(l.tenantConfig(id), "loftd.key"))
}

func (l layout) removeTenant(id tenant.ID) error {
	if err := os.RemoveAll(l.tenantDir(id)); err != nil {
		return fmt.Errorf("remove tenant data: %w", err)
	}
	return nil
}
