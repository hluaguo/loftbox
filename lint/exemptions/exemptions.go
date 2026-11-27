package exemptions

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

const Path = "lint/exemptions.json"

const OxlintPrefix = "oxlint:"

type Entry struct {
	Rule   string `json:"rule"`
	Path   string `json:"path"`
	Reason string `json:"reason"`
}

type File struct {
	Budget     int     `json:"budget"`
	Exemptions []Entry `json:"exemptions"`
}

func Parse(data []byte) (File, error) {
	var f File
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&f); err != nil {
		return File{}, fmt.Errorf("%s: %w", Path, err)
	}
	return f, nil
}

func Load(root string) (File, error) {
	data, err := os.ReadFile(filepath.Join(root, Path))
	if err != nil {
		return File{}, fmt.Errorf("read exemptions: %w", err)
	}
	return Parse(data)
}

func (f File) Validate(root string, knownRule func(string) bool) []error {
	var errs []error
	if len(f.Exemptions) > f.Budget {
		errs = append(errs, fmt.Errorf("%s: %d exemptions exceed budget %d", Path, len(f.Exemptions), f.Budget))
	}
	seen := map[Entry]bool{}
	for _, e := range f.Exemptions {
		key := Entry{Rule: e.Rule, Path: e.Path}
		switch {
		case seen[key]:
			errs = append(errs, fmt.Errorf("%s: duplicate exemption %s %s", Path, e.Rule, e.Path))
		case strings.ContainsAny(e.Path, "*?[]{}"):
			errs = append(errs, fmt.Errorf("%s: %s: globs are not allowed", Path, e.Path))
		case filepath.IsAbs(e.Path) || strings.Contains(e.Path, ".."):
			errs = append(errs, fmt.Errorf("%s: %s: paths are repo-relative", Path, e.Path))
		case strings.TrimSpace(e.Reason) == "":
			errs = append(errs, fmt.Errorf("%s: %s %s: missing reason", Path, e.Rule, e.Path))
		case !knownRule(e.Rule):
			errs = append(errs, fmt.Errorf("%s: unknown rule %q", Path, e.Rule))
		default:
			if info, err := os.Stat(filepath.Join(root, e.Path)); err != nil || info.IsDir() {
				errs = append(errs, fmt.Errorf("%s: %s is not a file", Path, e.Path))
			}
		}
		seen[key] = true
	}
	return errs
}

func (f File) Ratchet(base []byte) error {
	if base == nil {
		return nil
	}
	prev, err := Parse(base)
	if err != nil {
		return fmt.Errorf("exemptions on main: %w", err)
	}
	if f.Budget > prev.Budget {
		return fmt.Errorf("%s: budget %d is higher than %d on main", Path, f.Budget, prev.Budget)
	}
	return nil
}

type Matcher struct {
	entries []Entry
	used    map[int]bool
}

func (f File) Matcher() *Matcher {
	return &Matcher{entries: slices.Clone(f.Exemptions), used: map[int]bool{}}
}

func (m *Matcher) Exempt(rule, path string) bool {
	for i, e := range m.entries {
		if e.Rule == rule && e.Path == path {
			m.used[i] = true
			return true
		}
	}
	return false
}

func (m *Matcher) Stale(owns func(rule string) bool) error {
	var errs []error
	for i, e := range m.entries {
		if owns(e.Rule) && !m.used[i] {
			errs = append(errs, fmt.Errorf("%s: stale exemption %s %s: delete it and lower the budget", Path, e.Rule, e.Path))
		}
	}
	return errors.Join(errs...)
}
