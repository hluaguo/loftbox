package confined_test

import (
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"testing"

	"loftbox/internal/shared/confined"
)

func setup(t *testing.T) (*confined.Root, string, string) {
	t.Helper()
	base := t.TempDir()
	ws := filepath.Join(base, "workspace")
	if err := os.Mkdir(ws, 0o755); err != nil {
		t.Fatal(err)
	}
	outside := filepath.Join(base, "secret.txt")
	if err := os.WriteFile(outside, []byte("outside"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(ws, "abs-link")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("../secret.txt", filepath.Join(ws, "rel-link")); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(ws, "sub"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("..", filepath.Join(ws, "sub", "up")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("../abs-link", filepath.Join(ws, "sub", "inner")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("..", filepath.Join(ws, "parent")); err != nil {
		t.Fatal(err)
	}
	root, err := confined.Open(ws)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { root.Close() })
	return root, ws, outside
}

func TestEscapesFail(t *testing.T) {
	for _, name := range []string{"../secret.txt", "abs-link", "rel-link", "sub/inner", "parent/secret.txt", "sub/up/parent/secret.txt", "sub/../../secret.txt", "a\x00b"} {
		root, _, outside := setup(t)
		if f, err := root.Open(name); err == nil {
			data, _ := io.ReadAll(f)
			f.Close()
			t.Errorf("Open(%q) escaped and read %q", name, data)
		}
		if f, err := root.Create(name, 0o600); err == nil {
			f.Close()
			t.Errorf("Create(%q) escaped", name)
		}
		if _, err := root.Stat(name); err == nil {
			t.Errorf("Stat(%q) escaped", name)
		}
		if data, err := os.ReadFile(outside); err != nil || string(data) != "outside" {
			t.Fatalf("%q changed the outside file: %q %v", name, data, err)
		}
	}
}

func TestRemoveNeverReachesOutside(t *testing.T) {
	for _, name := range []string{"../secret.txt", "parent/secret.txt", "sub/up/parent/secret.txt"} {
		root, _, outside := setup(t)
		if err := root.Remove(name); err == nil {
			t.Errorf("Remove(%q) succeeded", name)
		}
		if _, err := os.Stat(outside); err != nil {
			t.Fatalf("Remove(%q) deleted the outside file", name)
		}
	}
	root, ws, outside := setup(t)
	if err := root.Remove("abs-link"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(filepath.Join(ws, "abs-link")); !errors.Is(err, fs.ErrNotExist) {
		t.Fatal("link still present")
	}
	if _, err := os.Stat(outside); err != nil {
		t.Fatal("removing a link deleted its target")
	}
}

func TestInsideWorks(t *testing.T) {
	root, ws, _ := setup(t)
	f, err := root.Create("/sub/note.txt", 0o640)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.WriteString("hello"); err != nil {
		t.Fatal(err)
	}
	f.Close()
	if data, err := os.ReadFile(filepath.Join(ws, "sub", "note.txt")); err != nil || string(data) != "hello" {
		t.Fatalf("read back %q %v", data, err)
	}
	if info, err := root.Stat("sub/note.txt"); err != nil || info.Size() != 5 {
		t.Fatalf("stat %v %v", info, err)
	}
	if err := root.Mkdir("sub/dir", 0o755); err != nil {
		t.Fatal(err)
	}
	entries, err := root.ReadDir("sub")
	if err != nil || len(entries) != 4 {
		t.Fatalf("readdir %v %v", entries, err)
	}
	if err := root.Rename("sub/note.txt", "moved.txt"); err != nil {
		t.Fatal(err)
	}
	if err := root.Rename("moved.txt", "../escaped.txt"); err == nil {
		t.Fatal("rename escaped the workspace")
	}
	if err := root.Rename("moved.txt", "parent/escaped.txt"); err == nil {
		t.Fatal("rename through a symlinked parent escaped")
	}
	if err := root.Remove("moved.txt"); err != nil {
		t.Fatal(err)
	}
	if err := root.Remove("sub/dir"); err != nil {
		t.Fatal(err)
	}
	if _, err := root.Stat("moved.txt"); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("after remove: %v", err)
	}
	if err := root.Remove("/"); err == nil {
		t.Fatal("removed the workspace root")
	}
}

func TestReadDirInfoIgnoresWorkingDirectory(t *testing.T) {
	root, ws, _ := setup(t)
	if err := os.WriteFile(filepath.Join(ws, "sub", "f.txt"), []byte("12345"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Chdir(t.TempDir())
	entries, err := root.ReadDir(".")
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]confined.Entry{}
	for _, e := range entries {
		got[e.Name] = e
	}
	if !got["sub"].IsDir() || got["abs-link"].Mode&fs.ModeSymlink == 0 || len(got) != 4 {
		t.Fatalf("root entries %+v", got)
	}
	sub, err := root.ReadDir("sub")
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range sub {
		if e.Name == "f.txt" && e.Size == 5 {
			return
		}
	}
	t.Fatalf("sub entries %+v", sub)
}

func TestOpenAppend(t *testing.T) {
	root, _, _ := setup(t)
	for _, chunk := range []string{"one\n", "two\n"} {
		f, err := root.OpenAppend("sub/log.jsonl", 0o600)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := f.WriteString(chunk); err != nil {
			f.Close()
			t.Fatal(err)
		}
		f.Close()
	}
	f, err := root.Open("sub/log.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	data, _ := io.ReadAll(f)
	if string(data) != "one\ntwo\n" {
		t.Fatalf("OpenAppend = %q", data)
	}
	if _, err := root.OpenAppend("rel-link", 0o600); err == nil {
		t.Fatal("OpenAppend followed symlink escape")
	}
}
