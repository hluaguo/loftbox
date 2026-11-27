package confined

import (
	"errors"
	"fmt"
	"io/fs"
	"path"
	"strings"
	"time"
)

type Entry struct {
	Name    string
	Mode    fs.FileMode
	Size    int64
	ModTime time.Time
}

func (e Entry) IsDir() bool { return e.Mode.IsDir() }

func entry(name string, info fs.FileInfo) Entry {
	return Entry{Name: name, Mode: info.Mode(), Size: info.Size(), ModTime: info.ModTime()}
}

var ErrEscape = errors.New("path escapes the workspace")

func Clean(name string) (string, error) {
	name = strings.TrimPrefix(name, "/")
	if name == "" {
		return ".", nil
	}
	if strings.ContainsRune(name, 0) || strings.Contains(name, "\\") {
		return "", fmt.Errorf("%q: %w", name, ErrEscape)
	}
	clean := path.Clean(name)
	if !fs.ValidPath(clean) {
		return "", fmt.Errorf("%q: %w", name, ErrEscape)
	}
	return clean, nil
}
