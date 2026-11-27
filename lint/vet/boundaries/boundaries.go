package boundaries

import (
	"strconv"
	"strings"

	"golang.org/x/tools/go/analysis"

	"loftbox/lint/vet/scope"
)

type rule struct {
	from    string
	only    []string
	banned  []string
	because string
}

var rules = []rule{
	{from: "internal/host", banned: []string{"internal/guest"}, because: "host code never links guest code"},
	{from: "internal/guest", banned: []string{"internal/host", "gateway"}, because: "the guest image carries no host or gateway code"},
	{from: "gateway", only: []string{"gateway", "internal/shared"}, because: "gateway/ imports only itself and internal/shared"},
	{from: "internal/shared", only: []string{"internal/shared"}, because: "internal/shared imports only itself"},
	{from: "cmd/loftd", banned: []string{"internal/host", "gateway"}, because: "loftd is the guest binary"},
	{from: "cmd/loftbox", banned: []string{"internal/guest"}, because: "loftbox is the host binary"},
}

var Analyzer = &analysis.Analyzer{
	Name: "boundaries",
	Doc:  "bans imports across the host, guest, gateway and shared areas",
	Run:  run,
}

func run(pass *analysis.Pass) (any, error) {
	for _, file := range pass.Files {
		for _, spec := range file.Imports {
			path, err := strconv.Unquote(spec.Path.Value)
			if err != nil || !scope.Local(path) {
				continue
			}
			for _, r := range rules {
				if scope.InPackage(pass, r.from) && r.violates(path) {
					pass.Reportf(spec.Pos(), "%s: %s", path, r.because)
				}
			}
		}
	}
	return nil, nil
}

func (r rule) violates(path string) bool {
	for _, area := range r.banned {
		if scope.Under(path, area) {
			return true
		}
	}
	if r.only == nil {
		return false
	}
	for _, area := range r.only {
		if scope.Under(path, area) {
			return false
		}
	}
	return strings.HasPrefix(path, scope.Module+"/")
}
