package nosleep

import (
	"go/ast"

	"golang.org/x/tools/go/analysis"

	"loftbox/lint/vet/scope"
)

var Analyzer = &analysis.Analyzer{
	Name: "nosleep",
	Doc:  "bans time.Sleep; wait on a channel, a ticker or internal/shared/clock",
	Run:  run,
}

func run(pass *analysis.Pass) (any, error) {
	scope.EachFile(pass, func(file *ast.File, _ bool) {
		scope.EachRef(pass, file, func(id *ast.Ident, pkg, name string) {
			if pkg == "time" && name == "Sleep" {
				pass.Reportf(id.Pos(), "time.Sleep: wait on a channel, a ticker or internal/shared/clock")
			}
		})
	})
	return nil, nil
}
