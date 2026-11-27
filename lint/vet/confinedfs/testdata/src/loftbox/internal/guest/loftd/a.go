package loftd

import (
	"net/http"
	"os"
	"path/filepath"
)

func F(name string) {
	_, _ = os.Open(name) // want "os.Open in loftd"
	_ = os.WriteFile(name, nil, 0o600) // want "os.WriteFile in loftd"
	_ = filepath.WalkDir(name, nil) // want "path/filepath.WalkDir in loftd"
	_ = http.FileServer(http.Dir(name)) // want "net/http.FileServer in loftd" "net/http.Dir in loftd"
	_ = filepath.Join(name, "x")
	_ = os.Getenv("X")
}

func G() {
	open := os.Open // want "os.Open in loftd"
	_, _ = open("x")
}

func H(f *os.File) {
	entries, _ := f.ReadDir(-1) // want "os.\\(\\*File\\).ReadDir in loftd"
	for _, e := range entries {
		_, _ = e.Info() // want "io/fs.\\(DirEntry\\).Info in loftd"
	}
	_, _ = f.Readdirnames(-1)
}
