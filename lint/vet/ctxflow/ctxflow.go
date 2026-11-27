package ctxflow

import (
	"go/ast"

	"golang.org/x/tools/go/analysis"

	"loftbox/lint/vet/scope"
)

var Analyzer = &analysis.Analyzer{
	Name: "ctxflow",
	Doc:  "bans context.Background and context.TODO outside main and tests",
	Run:  run,
}

func run(pass *analysis.Pass) (any, error) {
	if scope.IsMain(pass) {
		return nil, nil
	}
	scope.EachFile(pass, func(file *ast.File, test bool) {
		if test {
			return
		}
		scope.EachRef(pass, file, func(id *ast.Ident, pkg, name string) {
			if pkg == "context" && (name == "Background" || name == "TODO") {
				pass.Reportf(id.Pos(), "context.%s: accept a context from the caller", name)
			}
		})
	})
	return nil, nil
}
