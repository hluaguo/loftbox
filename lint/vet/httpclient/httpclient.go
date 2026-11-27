package httpclient

import (
	"go/ast"
	"go/token"
	"go/types"

	"golang.org/x/tools/go/analysis"

	"loftbox/lint/vet/scope"
)

var bannedVars = map[string]bool{"DefaultClient": true, "DefaultTransport": true}

var bannedFuncs = map[string]bool{"Get": true, "Head": true, "Post": true, "PostForm": true}

var bannedTypes = map[string]bool{"Client": true, "Server": true, "Transport": true}

var Analyzer = &analysis.Analyzer{
	Name: "httpclient",
	Doc:  "bans HTTP clients, transports and servers not built by internal/shared/httpx",
	Run:  run,
}

func run(pass *analysis.Pass) (any, error) {
	if scope.InPackage(pass, "internal/shared/httpx") {
		return nil, nil
	}
	scope.EachFile(pass, func(file *ast.File, _ bool) {
		ast.Inspect(file, func(n ast.Node) bool {
			switch n := n.(type) {
			case *ast.SelectorExpr:
				if v, ok := pass.TypesInfo.Uses[n.Sel].(*types.Var); ok && isHTTP(v.Pkg()) && bannedVars[v.Name()] {
					pass.Reportf(n.Pos(), "http.%s: use internal/shared/httpx", v.Name())
				}
			case *ast.CallExpr:
				if scope.IsBuiltin(pass, n, "new") && len(n.Args) == 1 {
					report(pass, n.Pos(), pass.TypesInfo.TypeOf(n.Args[0]))
				}
			case *ast.CompositeLit:
				report(pass, n.Pos(), pass.TypesInfo.TypeOf(n))
			}
			return true
		})
		scope.EachRef(pass, file, func(id *ast.Ident, pkg, name string) {
			if pkg == "net/http" && bannedFuncs[name] {
				pass.Reportf(id.Pos(), "http.%s uses the default client: use internal/shared/httpx", name)
			}
		})
	})
	return nil, nil
}

func report(pass *analysis.Pass, pos token.Pos, t types.Type) {
	named, ok := types.Unalias(t).(*types.Named)
	if ok && isHTTP(named.Obj().Pkg()) && bannedTypes[named.Obj().Name()] {
		pass.Reportf(pos, "http.%s literal: build it with internal/shared/httpx", named.Obj().Name())
	}
}

func isHTTP(pkg *types.Package) bool {
	return pkg != nil && pkg.Path() == "net/http"
}
