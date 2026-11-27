package nofatal

import (
	"go/ast"

	"golang.org/x/tools/go/analysis"

	"loftbox/lint/vet/scope"
)

var banned = map[string]map[string]bool{
	"os":  {"Exit": true},
	"log": {"Fatal": true, "Fatalf": true, "Fatalln": true, "Panic": true, "Panicf": true, "Panicln": true},
}

var Analyzer = &analysis.Analyzer{
	Name: "nofatal",
	Doc:  "bans panic, os.Exit and log.Fatal/Panic outside package main",
	Run:  run,
}

func run(pass *analysis.Pass) (any, error) {
	if scope.IsMain(pass) {
		return nil, nil
	}
	scope.EachFile(pass, func(file *ast.File, _ bool) {
		ast.Inspect(file, func(n ast.Node) bool {
			if call, ok := n.(*ast.CallExpr); ok && scope.IsBuiltin(pass, call, "panic") {
				pass.Reportf(call.Pos(), "panic outside main: return an error")
			}
			return true
		})
		scope.EachRef(pass, file, func(id *ast.Ident, pkg, name string) {
			if banned[pkg][name] {
				pass.Reportf(id.Pos(), "%s.%s outside main: return an error", pkg, name)
			}
		})
	})
	return nil, nil
}
