package testskip

import (
	"go/ast"
	"strings"

	"golang.org/x/tools/go/analysis"

	"loftbox/lint/vet/scope"
)

var Analyzer = &analysis.Analyzer{
	Name: "testskip",
	Doc:  "bans skipped tests: a test that cannot run must fail",
	Run:  run,
}

func run(pass *analysis.Pass) (any, error) {
	scope.EachFile(pass, func(file *ast.File, _ bool) {
		scope.EachRef(pass, file, func(id *ast.Ident, pkg, name string) {
			if pkg == "testing" && (name == "Short" || strings.HasSuffix(name, ".Skip") || strings.HasSuffix(name, ".Skipf") || strings.HasSuffix(name, ".SkipNow")) {
				pass.Reportf(id.Pos(), "testing %s: tests never skip; fail with the reason instead", name)
			}
		})
	})
	return nil, nil
}
