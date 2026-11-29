//go:build !linux

package confined

import (
	"fmt"
	"io/fs"
	"os"
	"path"
)

type Root struct {
	root *os.Root
}

func Open(dir string) (*Root, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, fmt.Errorf("open workspace: %w", err)
	}
	return &Root{root: root}, nil
}

func (r *Root) Close() error { return r.root.Close() }

func (r *Root) clean(name string) (string, error) { return Clean(name) }

func (r *Root) Open(name string) (*os.File, error) {
	clean, err := r.clean(name)
	if err != nil {
		return nil, err
	}
	return r.root.Open(clean)
}

func (r *Root) Create(name string, perm fs.FileMode) (*os.File, error) {
	clean, err := r.clean(name)
	if err != nil {
		return nil, err
	}
	return r.root.OpenFile(clean, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, perm)
}

func (r *Root) CreateExclusive(name string, perm fs.FileMode) (*os.File, error) {
	clean, err := r.clean(name)
	if err != nil {
		return nil, err
	}
	return r.root.OpenFile(clean, os.O_WRONLY|os.O_CREATE|os.O_EXCL, perm)
}

func (r *Root) OpenAppend(name string, perm fs.FileMode) (*os.File, error) {
	clean, err := r.clean(name)
	if err != nil {
		return nil, err
	}
	return r.root.OpenFile(clean, os.O_WRONLY|os.O_CREATE|os.O_APPEND, perm)
}

func (r *Root) Stat(name string) (fs.FileInfo, error) {
	clean, err := r.clean(name)
	if err != nil {
		return nil, err
	}
	return r.root.Stat(clean)
}

func (r *Root) Remove(name string) error {
	clean, err := r.clean(name)
	if err != nil {
		return err
	}
	if clean == "." {
		return &fs.PathError{Op: "remove", Path: name, Err: fs.ErrPermission}
	}
	return r.root.Remove(clean)
}

func (r *Root) Mkdir(name string, perm fs.FileMode) error {
	clean, err := r.clean(name)
	if err != nil {
		return err
	}
	if clean == "." {
		return &fs.PathError{Op: "mkdir", Path: name, Err: fs.ErrPermission}
	}
	return r.root.Mkdir(clean, perm)
}

func (r *Root) ReadDir(name string) ([]Entry, error) {
	clean, err := r.clean(name)
	if err != nil {
		return nil, err
	}
	f, err := r.root.Open(clean)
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
		if info, err := r.root.Lstat(path.Join(clean, n)); err == nil {
			out = append(out, entry(n, info))
		}
	}
	return out, nil
}

func (r *Root) Rename(from, to string) error {
	src, err := r.clean(from)
	if err != nil {
		return err
	}
	dst, err := r.clean(to)
	if err != nil {
		return err
	}
	if src == "." || dst == "." {
		return &fs.PathError{Op: "rename", Path: from, Err: fs.ErrPermission}
	}
	return r.root.Rename(src, dst)
}

func (r *Root) RenameNew(from, to string) error {
	src, err := r.clean(from)
	if err != nil {
		return err
	}
	dst, err := r.clean(to)
	if err != nil {
		return err
	}
	if src == "." || dst == "." {
		return &fs.PathError{Op: "rename", Path: from, Err: fs.ErrPermission}
	}
	if err := r.root.Link(src, dst); err != nil {
		return err
	}
	return r.root.Remove(src)
}
