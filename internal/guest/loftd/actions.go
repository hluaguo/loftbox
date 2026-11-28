package loftd

import (
	"errors"
	"fmt"
	"io/fs"
	"sync"

	"loftbox/internal/shared/confined"
)

const MaxActionsBytes = 8 << 20

type ActionsLog struct {
	mu   sync.Mutex
	root *confined.Root
	name string
	max  int64
	size int64
}

func OpenActionsLog(root *confined.Root, name string, max int64) (*ActionsLog, error) {
	if root == nil {
		return nil, fmt.Errorf("actions log %s: no root", name)
	}
	l := &ActionsLog{root: root, name: name, max: max}
	info, err := root.Stat(name)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return l, nil
		}
		return nil, fmt.Errorf("stat %s: %w", name, err)
	}
	l.size = info.Size()
	return l, nil
}

func (l *ActionsLog) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.max > 0 && l.size > 0 && l.size+int64(len(p)) > l.max {
		if err := l.root.Rename(l.name, l.name+".1"); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return 0, fmt.Errorf("rotate %s: %w", l.name, err)
		}
		l.size = 0
	}
	f, err := l.root.OpenAppend(l.name, 0o640)
	if err != nil {
		return 0, fmt.Errorf("open %s: %w", l.name, err)
	}
	n, err := f.Write(p)
	cerr := f.Close()
	l.size += int64(n)
	if err != nil {
		return n, fmt.Errorf("write %s: %w", l.name, err)
	}
	if cerr != nil {
		return n, fmt.Errorf("close %s: %w", l.name, cerr)
	}
	return n, nil
}
