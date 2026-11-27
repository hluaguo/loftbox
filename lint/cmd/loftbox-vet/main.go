package main

import (
	"errors"
	"flag"
	"fmt"
	"go/token"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"

	"golang.org/x/tools/go/analysis"
	"golang.org/x/tools/go/analysis/checker"
	"golang.org/x/tools/go/packages"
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
	if err := flags.Parse(args); err != nil {
		return 2
	}
	root, err := filepath.Abs(*dir)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 2
	}
	findings, err := lint(root, *sandbox)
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

func lint(root string, sandbox bool) ([]finding, error) {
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
	match := file.Matcher()
	modules, err := findModules(root)
	if err != nil {
		return nil, err
	}
	if len(modules) == 0 {
		return nil, errors.New("no Go modules found")
	}
	for _, mod := range modules {
		found, err := analyze(root, mod, all)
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

func analyze(root, mod string, all []*analysis.Analyzer) ([]finding, error) {
	cfg := &packages.Config{Mode: packages.LoadAllSyntax, Tests: true, Dir: mod}
	pkgs, err := packages.Load(cfg, "./...")
	if err != nil {
		return nil, fmt.Errorf("load %s: %w", mod, err)
	}
	var out []finding
	var roots []*packages.Package
	for _, p := range pkgs {
		if strings.HasSuffix(p.ID, ".test") {
			continue
		}
		for _, e := range p.Errors {
			out = append(out, finding{path: rel(root, mod), rule: "load", message: e.Error()})
		}
		roots = append(roots, p)
	}
	if len(out) > 0 {
		return out, nil
	}
	graph, err := checker.Analyze(all, roots, nil)
	if err != nil {
		return nil, fmt.Errorf("analyze %s: %w", mod, err)
	}
	unusedSeen := map[string]bool{}
	type pkgObject struct {
		pkg string
		obj unused.Object
	}
	var unusedObjs []pkgObject
	for act := range graph.All() {
		if !act.IsRoot {
			continue
		}
		if act.Err != nil {
			return nil, fmt.Errorf("%s: %w", act, act.Err)
		}
		fset := act.Package.Fset
		for _, d := range act.Diagnostics {
			out = append(out, at(root, fset.Position(d.Pos), act.Analyzer.Name, d.Message))
		}
		if res, ok := act.Result.(unused.Result); ok {
			for _, o := range res.Used {
				unusedSeen[unusedKey(act.Package.PkgPath, o)] = true
			}
			for _, o := range res.Unused {
				unusedObjs = append(unusedObjs, pkgObject{act.Package.PkgPath, o})
				key := unusedKey(act.Package.PkgPath, o)
				if _, ok := unusedSeen[key]; !ok {
					unusedSeen[key] = false
				}
			}
		}
	}
	for _, u := range unusedObjs {
		if !unusedSeen[unusedKey(u.pkg, u.obj)] {
			out = append(out, at(root, u.obj.DisplayPosition, unused.Analyzer.Analyzer.Name, fmt.Sprintf("%s %s is unused", u.obj.Kind, u.obj.Name)))
		}
	}
	return out, nil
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
