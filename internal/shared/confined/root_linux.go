package confined

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"

	"golang.org/x/sys/unix"
)

const resolve = unix.RESOLVE_BENEATH | unix.RESOLVE_NO_MAGICLINKS

type Root struct {
	dir *os.File
}

func Open(dir string) (*Root, error) {
	f, err := os.OpenFile(dir, unix.O_DIRECTORY|unix.O_PATH|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, fmt.Errorf("open workspace: %w", err)
	}
	r := &Root{dir: f}
	if _, err := r.Stat("."); err != nil {
		f.Close()
		if errors.Is(err, unix.ENOSYS) {
			return nil, fmt.Errorf("openat2 is unavailable (a seccomp filter such as systemd RestrictSUIDSGID= blocks it): %w", err)
		}
		return nil, fmt.Errorf("open workspace: %w", err)
	}
	return r, nil
}

func (r *Root) Close() error { return r.dir.Close() }

func (r *Root) openat(name string, flags int, perm uint32) (*os.File, error) {
	clean, err := Clean(name)
	if err != nil {
		return nil, err
	}
	how := unix.OpenHow{Flags: uint64(flags | unix.O_CLOEXEC), Mode: uint64(perm), Resolve: resolve}
	for {
		fd, err := unix.Openat2(int(r.dir.Fd()), clean, &how)
		if errors.Is(err, unix.EINTR) || errors.Is(err, unix.EAGAIN) {
			continue
		}
		if errors.Is(err, unix.EXDEV) {
			return nil, &fs.PathError{Op: "open", Path: name, Err: ErrEscape}
		}
		if err != nil {
			return nil, &fs.PathError{Op: "open", Path: name, Err: err}
		}
		return os.NewFile(uintptr(fd), clean), nil
	}
}

func (r *Root) Open(name string) (*os.File, error) {
	return r.openat(name, unix.O_RDONLY|unix.O_NONBLOCK, 0)
}

func (r *Root) Create(name string, perm fs.FileMode) (*os.File, error) {
	return r.openat(name, unix.O_WRONLY|unix.O_CREAT|unix.O_TRUNC, uint32(perm.Perm()))
}

func (r *Root) CreateExclusive(name string, perm fs.FileMode) (*os.File, error) {
	return r.openat(name, unix.O_WRONLY|unix.O_CREAT|unix.O_EXCL, uint32(perm.Perm()))
}

func (r *Root) OpenAppend(name string, perm fs.FileMode) (*os.File, error) {
	return r.openat(name, unix.O_WRONLY|unix.O_CREAT|unix.O_APPEND, uint32(perm.Perm()))
}

func (r *Root) Stat(name string) (fs.FileInfo, error) {
	f, err := r.openat(name, unix.O_PATH, 0)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return f.Stat()
}

func (r *Root) parent(name string) (*os.File, string, error) {
	clean, err := Clean(name)
	if err != nil {
		return nil, "", err
	}
	if clean == "." {
		return nil, "", &fs.PathError{Op: "modify", Path: name, Err: fs.ErrPermission}
	}
	dir, err := r.openat(path.Dir(clean), unix.O_PATH|unix.O_DIRECTORY, 0)
	if err != nil {
		return nil, "", err
	}
	return dir, path.Base(clean), nil
}

func (r *Root) Remove(name string) error {
	dir, base, err := r.parent(name)
	if err != nil {
		return err
	}
	defer dir.Close()
	err = unix.Unlinkat(int(dir.Fd()), base, 0)
	if errors.Is(err, unix.EISDIR) {
		err = unix.Unlinkat(int(dir.Fd()), base, unix.AT_REMOVEDIR)
	}
	if err != nil {
		return &fs.PathError{Op: "remove", Path: name, Err: err}
	}
	return nil
}

func (r *Root) Mkdir(name string, perm fs.FileMode) error {
	dir, base, err := r.parent(name)
	if err != nil {
		return err
	}
	defer dir.Close()
	if err := unix.Mkdirat(int(dir.Fd()), base, uint32(perm.Perm())); err != nil {
		return &fs.PathError{Op: "mkdir", Path: name, Err: err}
	}
	return nil
}

func (r *Root) ReadDir(name string) ([]Entry, error) {
	clean, err := Clean(name)
	if err != nil {
		return nil, err
	}
	f, err := r.openat(clean, unix.O_RDONLY|unix.O_DIRECTORY, 0)
	if err != nil {
		return nil, err
	}
	names, err := f.Readdirnames(-1)
	f.Close()
	if err != nil {
		return nil, err
	}
	out := make([]Entry, 0, len(names))
	for _, n := range names {
		lf, err := r.openat(path.Join(clean, n), unix.O_PATH|unix.O_NOFOLLOW, 0)
		if err != nil {
			continue
		}
		info, err := lf.Stat()
		lf.Close()
		if err == nil {
			out = append(out, entry(n, info))
		}
	}
	return out, nil
}

func (r *Root) Rename(from, to string) error {
	return r.rename(from, to, 0)
}

func (r *Root) RenameNew(from, to string) error {
	return r.rename(from, to, unix.RENAME_NOREPLACE)
}

func (r *Root) rename(from, to string, flags uint) error {
	srcDir, srcBase, err := r.parent(from)
	if err != nil {
		return err
	}
	defer srcDir.Close()
	dstDir, dstBase, err := r.parent(to)
	if err != nil {
		return err
	}
	defer dstDir.Close()
	if err := unix.Renameat2(int(srcDir.Fd()), srcBase, int(dstDir.Fd()), dstBase, flags); err != nil {
		return &fs.PathError{Op: "rename", Path: from, Err: err}
	}
	return nil
}
