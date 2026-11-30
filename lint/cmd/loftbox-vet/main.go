package main

import (
	"crypto/sha256"
	"errors"
	"flag"
	"fmt"
	"go/token"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"slices"
	"strings"

	"golang.org/x/tools/go/analysis"
	"golang.org/x/tools/go/packages"
	"honnef.co/go/tools/config"
	"honnef.co/go/tools/lintcmd/cache"
	"honnef.co/go/tools/lintcmd/runner"
	"honnef.co/go/tools/unused"

	"loftbox/lint/exemptions"
	"loftbox/lint/repo"
)

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

type finding struct {
	path, rule, message string
	line, col           int
}

func (f finding) String() string {
	if f.line == 0 {
		return fmt.Sprintf("%s: %s: %s", f.path, f.rule, f.message)
	}
	return fmt.Sprintf("%s:%d:%d: %s: %s", f.path, f.line, f.col, f.rule, f.message)
}

func run(args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("loftbox-vet", flag.ContinueOnError)
	flags.SetOutput(stderr)
	dir := flags.String("C", ".", "repository root")
	sandbox := flags.Bool("sandbox", false, "Nix build sandbox: lint the Go modules present, skip noshell, file existence and the budget ratchet against main")
	batch := flags.Int("batch", defaultBatchSize, "packages analysed per batch; 1 keeps the smallest peak")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if *batch < 1 {
		fmt.Fprintln(stderr, "loftbox-vet: -batch must be at least 1")
		return 2
	}
	root, err := filepath.Abs(*dir)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 2
	}
	findings, err := lint(root, *sandbox, *batch, stderr)
	if err != nil {
		fmt.Fprintln(stderr, "loftbox-vet:", err)
		return 2
	}
	for _, f := range findings {
		fmt.Fprintln(stdout, f)
	}
	if len(findings) > 0 {
		fmt.Fprintf(stderr, "loftbox-vet: %d finding(s)\n", len(findings))
		return 1
	}
	return 0
}

const defaultBatchSize = 64
const browserBuildFlag = "-tags=browser"

type unusedObject struct {
	pkg string
	obj unused.Object
}

func saltAnalysisCache(root string) error {
	exe, err := os.Executable()
	if err != nil {
		return fmt.Errorf("locate analyzer: %w", err)
	}
	f, err := os.Open(exe)
	if err != nil {
		return fmt.Errorf("open analyzer: %w", err)
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return fmt.Errorf("hash analyzer: %w", err)
	}
	cache.SetSalt(h.Sum([]byte(root)))
	return nil
}

func lint(root string, sandbox bool, batchSize int, progress io.Writer) ([]finding, error) {
	all := analyzers()
	known := ruleNames(all)
	file, err := exemptions.Load(root)
	if err != nil {
		return nil, err
	}
	var out []finding
	validateRoot := root
	if sandbox {
		file = presentOnly(root, file)
	}
	for _, err := range file.Validate(validateRoot, func(r string) bool { return known[r] || strings.HasPrefix(r, exemptions.OxlintPrefix) }) {
		out = append(out, finding{path: exemptions.Path, rule: "exemptions", message: err.Error()})
	}
	if !sandbox {
		base, err := mainExemptions(root)
		if err != nil {
			return nil, err
		}
		if err := file.Ratchet(base); err != nil {
			out = append(out, finding{path: exemptions.Path, rule: "exemptions", message: err.Error()})
		}
	}
	cacheDir := filepath.Join(root, ".lab", "vet-cache")
	if sandbox {
		cacheDir, err = os.MkdirTemp("", "loftbox-vet-cache-")
		if err != nil {
			return nil, fmt.Errorf("vet cache: %w", err)
		}
		defer os.RemoveAll(cacheDir)
	} else {
		if err := os.MkdirAll(cacheDir, 0o700); err != nil {
			return nil, fmt.Errorf("vet cache: %w", err)
		}
		if err := saltAnalysisCache(root); err != nil {
			return nil, err
		}
	}
	diskCache, err := cache.Open(cacheDir)
	if err != nil {
		return nil, fmt.Errorf("vet cache: %w", err)
	}
	defer diskCache.Close()
	workers := runtime.GOMAXPROCS(1)
	r, err := runner.New(config.DefaultConfig, diskCache)
	runtime.GOMAXPROCS(workers)
	if err != nil {
		return nil, fmt.Errorf("vet runner: %w", err)
	}
	match := file.Matcher()
	modules, err := findModules(root)
	if err != nil {
		return nil, err
	}
	if len(modules) == 0 {
		return nil, errors.New("no Go modules found")
	}
	for _, mod := range modules {
		found, err := analyzeModule(root, mod, all, batchSize, progress, r)
		if err != nil {
			return nil, err
		}
		out = append(out, found...)
	}
	if !sandbox {
		found, err := repoChecks(root)
		if err != nil {
			return nil, err
		}
		out = append(out, found...)
	}
	kept := out[:0]
	for _, f := range out {
		if !match.Exempt(f.rule, f.path) {
			kept = append(kept, f)
		}
	}
	if err := match.Stale(func(r string) bool { return known[r] }); err != nil {
		for _, msg := range strings.Split(err.Error(), "\n") {
			kept = append(kept, finding{path: exemptions.Path, rule: "exemptions", message: msg})
		}
	}
	slices.SortFunc(kept, func(a, b finding) int {
		return strings.Compare(fmt.Sprintf("%s\x00%08d\x00%08d\x00%s", a.path, a.line, a.col, a.rule), fmt.Sprintf("%s\x00%08d\x00%08d\x00%s", b.path, b.line, b.col, b.rule))
	})
	return slices.Compact(kept), nil
}

func presentOnly(root string, f exemptions.File) exemptions.File {
	kept := f.Exemptions[:0:0]
	for _, e := range f.Exemptions {
		if info, err := os.Stat(filepath.Join(root, e.Path)); err == nil && !info.IsDir() && strings.HasSuffix(e.Path, ".go") {
			kept = append(kept, e)
		}
	}
	return exemptions.File{Budget: f.Budget, Exemptions: kept}
}

func mainExemptions(root string) ([]byte, error) {
	cmd := exec.Command("git", "-C", root, "show", "main:"+exemptions.Path)
	data, err := cmd.Output()
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		if probe := exec.Command("git", "-C", root, "rev-parse", "--verify", "--quiet", "main"); probe.Run() != nil {
			return nil, errors.New("no main branch to ratchet the exemption budget against")
		}
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("git show main:%s: %w", exemptions.Path, err)
	}
	return data, nil
}

func findModules(root string) ([]string, error) {
	var mods []string
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() && path != root && (strings.HasPrefix(d.Name(), ".") || d.Name() == "testdata" || d.Name() == "node_modules" || d.Name() == "vendor") {
			return filepath.SkipDir
		}
		if !d.IsDir() && d.Name() == "go.mod" {
			mods = append(mods, filepath.Dir(path))
		}
		return nil
	})
	return mods, err
}

func modulePackages(mod string) ([]string, error) {
	cfg := &packages.Config{Mode: packages.NeedName, Dir: mod, BuildFlags: []string{browserBuildFlag}}
	pkgs, err := packages.Load(cfg, "./...")
	if err != nil {
		return nil, fmt.Errorf("list %s: %w", mod, err)
	}
	seen := map[string]bool{}
	var out []string
	for _, p := range pkgs {
		if p.PkgPath == "" || seen[p.PkgPath] {
			continue
		}
		seen[p.PkgPath] = true
		out = append(out, p.PkgPath)
	}
	slices.Sort(out)
	return out, nil
}

func analyzeModule(root, mod string, all []*analysis.Analyzer, batchSize int, progress io.Writer, r *runner.Runner) ([]finding, error) {
	pkgs, err := modulePackages(mod)
	if err != nil {
		return nil, err
	}
	if len(pkgs) == 0 {
		return nil, nil
	}
	batches := (len(pkgs) + batchSize - 1) / batchSize
	var out []finding
	used := map[string]bool{}
	var unusedObjs []unusedObject
	for i := 0; i < len(pkgs); i += batchSize {
		end := min(i+batchSize, len(pkgs))
		batch := pkgs[i:end]
		fmt.Fprintf(progress, "loftbox-vet: %s batch %d/%d: %s\n", rel(root, mod), i/batchSize+1, batches, strings.Join(batch, " "))
		found, batchUsed, batchUnused, err := analyzeBatch(root, mod, all, batch, r)
		if err != nil {
			return nil, err
		}
		out = append(out, found...)
		for _, u := range batchUsed {
			used[unusedKey(u.pkg, u.obj)] = true
		}
		unusedObjs = append(unusedObjs, batchUnused...)
		debug.FreeOSMemory()
	}
	for _, u := range unusedObjs {
		if !used[unusedKey(u.pkg, u.obj)] {
			out = append(out, at(root, u.obj.DisplayPosition, unused.Analyzer.Analyzer.Name, fmt.Sprintf("%s %s is unused", u.obj.Kind, u.obj.Name)))
		}
	}
	return out, nil
}

func analyzeBatch(root, mod string, all []*analysis.Analyzer, patterns []string, r *runner.Runner) ([]finding, []unusedObject, []unusedObject, error) {
	results, err := r.Run(&packages.Config{Tests: true, Dir: mod, BuildFlags: []string{browserBuildFlag}}, all, patterns)
	if err != nil {
		return nil, nil, nil, fmt.Errorf("analyze %s: %w", mod, err)
	}
	var out []finding
	var used, unusedObjs []unusedObject
	for _, res := range results {
		if !res.Initial || strings.HasSuffix(res.Package.ID, ".test") {
			continue
		}
		if res.Failed {
			for _, e := range res.Errors {
				out = append(out, finding{path: rel(root, mod), rule: "load", message: e.Error()})
			}
			continue
		}
		data, err := res.Load()
		if err != nil {
			return nil, nil, nil, fmt.Errorf("result %s: %w", res.Package.PkgPath, err)
		}
		for _, d := range data.Diagnostics {
			out = append(out, finding{path: rel(root, d.Position.Filename), line: d.Position.Line, col: d.Position.Column, rule: d.Category, message: d.Message})
		}
		for _, o := range data.Unused.Used {
			used = append(used, unusedObject{res.Package.PkgPath, o})
		}
		for _, o := range data.Unused.Unused {
			unusedObjs = append(unusedObjs, unusedObject{res.Package.PkgPath, o})
		}
	}
	return out, used, unusedObjs, nil
}

func unusedKey(pkg string, o unused.Object) string {
	return fmt.Sprintf("%s\x00%s\x00%d\x00%s", strings.TrimSuffix(pkg, "_test"), filepath.Base(o.Position.Filename), o.Position.Line, o.Name)
}

func at(root string, pos token.Position, rule, msg string) finding {
	return finding{path: rel(root, pos.Filename), line: pos.Line, col: pos.Column, rule: rule, message: msg}
}

func rel(root, path string) string {
	if r, err := filepath.Rel(root, path); err == nil && !strings.HasPrefix(r, "..") {
		return filepath.ToSlash(r)
	}
	return path
}

func repoChecks(root string) ([]finding, error) {
	var out []finding
	err := repo.Walk(root, func(path string, data []byte) error {
		for _, f := range repo.Shell(path, data) {
			out = append(out, finding{path: f.Path, rule: f.Rule, message: f.Message})
		}
		return nil
	})
	return out, err
}
