package tenantid

import (
	"go/ast"
	"go/types"
	"regexp"

	"golang.org/x/tools/go/analysis"

	"loftbox/lint/vet/scope"
)

var identifier = regexp.MustCompile(`(?i)^(tenant|user|owner)(_?ids?|s)?$|(?i)(tenant|user|owner)_?ids?$`)

var Analyzer = &analysis.Analyzer{
	Name: "tenantid",
	Doc:  "bans string-typed tenant or user identifiers in host packages; use tenant.ID",
	Run:  run,
}

func run(pass *analysis.Pass) (any, error) {
	if !scope.InPackage(pass, "internal/host") && !scope.InPackage(pass, "gateway") {
		return nil, nil
	}
	scope.EachFile(pass, func(file *ast.File, _ bool) {
		ast.Inspect(file, func(n ast.Node) bool {
			id, ok := n.(*ast.Ident)
			if !ok || !identifier.MatchString(id.Name) {
				return true
			}
			v, ok := pass.TypesInfo.Defs[id].(*types.Var)
			if ok && stringly(v.Type()) {
				pass.Reportf(id.Pos(), "%s is a string: tenant and user identifiers are tenant.ID", id.Name)
			}
			return true
		})
	})
	return nil, nil
}

func stringly(t types.Type) bool {
	switch t := types.Unalias(t).(type) {
	case *types.Basic:
		return t.Kind() == types.String
	case *types.Slice:
		return stringly(t.Elem())
	case *types.Map:
		return stringly(t.Key())
	case *types.Pointer:
		return stringly(t.Elem())
	}
	return false
}
