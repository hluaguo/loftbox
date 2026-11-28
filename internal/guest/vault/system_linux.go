//go:build linux

package vault

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"

	"golang.org/x/sys/unix"

	"loftbox/internal/shared/secret"
)

const cryptsetupWrongKeyExit = 2

type Linux struct {
	Cryptsetup string
	MkfsExt4   string
	MapperDir  string
}

func NewSystem() (System, error) {
	return Linux{Cryptsetup: "cryptsetup", MkfsExt4: "mkfs.ext4", MapperDir: "/dev/mapper"}, nil
}

func (l Linux) run(ctx context.Context, key secret.Value, name string, args ...string) error {
	cmd := exec.CommandContext(ctx, name, args...)
	var stdin bytes.Buffer
	if !key.IsZero() {
		if _, err := key.WriteTo(&stdin); err != nil {
			return fmt.Errorf("%s: %w", name, err)
		}
		defer clear(stdin.Bytes())
	}
	cmd.Stdin = &stdin
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	err := cmd.Run()
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		return &commandError{name: filepath.Base(name), code: exit.ExitCode(), stderr: strings.TrimSpace(stderr.String())}
	}
	if err != nil {
		return fmt.Errorf("%s: %w", name, err)
	}
	return nil
}

type commandError struct {
	name   string
	code   int
	stderr string
}

func (e *commandError) Error() string {
	return fmt.Sprintf("%s exited %d: %s", e.name, e.code, e.stderr)
}

func (l Linux) Format(ctx context.Context, container string, key secret.Value) error {
	return l.run(ctx, key, l.Cryptsetup, "luksFormat", "--batch-mode", "--type", "luks2",
		"--pbkdf", "pbkdf2", "--pbkdf-force-iterations", "1000", "--key-file", "-", container)
}

func (l Linux) Open(ctx context.Context, container, mapper string, key secret.Value) error {
	err := l.run(ctx, key, l.Cryptsetup, "open", "--type", "luks2", "--key-file", "-", container, mapper)
	var ce *commandError
	if errors.As(err, &ce) && ce.code == cryptsetupWrongKeyExit {
		return ErrWrongKey
	}
	return err
}

func (l Linux) Close(ctx context.Context, mapper string) error {
	return l.run(ctx, secret.Value{}, l.Cryptsetup, "close", "--deferred", mapper)
}

func (l Linux) Mappings(agent string) ([]string, error) {
	entries, err := os.ReadDir(l.MapperDir)
	if err != nil {
		return nil, fmt.Errorf("list %s: %w", l.MapperDir, err)
	}
	var out []string
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), MapperPrefix(agent)) {
			out = append(out, e.Name())
		}
	}
	return out, nil
}

func (l Linux) Mkfs(ctx context.Context, mapper string) error {
	return l.run(ctx, secret.Value{}, l.MkfsExt4, "-q", "-F", "-m", "0", "-L", "loft-vault", filepath.Join(l.MapperDir, mapper))
}

func (l Linux) Mount(mapper, target string) error {
	if err := unix.Mount(filepath.Join(l.MapperDir, mapper), target, "ext4", unix.MS_NOSUID|unix.MS_NODEV, ""); err != nil {
		return fmt.Errorf("mount vault: %w", err)
	}
	return nil
}

func (l Linux) Unmount(target string) error {
	if err := unix.Unmount(target, unix.MNT_DETACH); err != nil {
		return fmt.Errorf("unmount vault: %w", err)
	}
	return nil
}

func (l Linux) Mounted(target string) (bool, error) { return Mountpoint(target) }

func (l Linux) Own(path, name string) error {
	u, err := user.Lookup(name)
	if err != nil {
		return fmt.Errorf("user %s: %w", name, err)
	}
	uid, err := strconv.Atoi(u.Uid)
	if err != nil {
		return fmt.Errorf("uid %s: %w", u.Uid, err)
	}
	gid, err := strconv.Atoi(u.Gid)
	if err != nil {
		return fmt.Errorf("gid %s: %w", u.Gid, err)
	}
	if err := os.Lchown(path, uid, gid); err != nil {
		return fmt.Errorf("own vault: %w", err)
	}
	if err := os.Chmod(path, 0o700); err != nil {
		return fmt.Errorf("chmod vault: %w", err)
	}
	return nil
}
