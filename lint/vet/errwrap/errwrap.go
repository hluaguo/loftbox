package errwrap

import (
	"go/ast"
	"go/constant"
	"go/types"

	"golang.org/x/tools/go/analysis"

	"loftbox/lint/vet/scope"
)

var errorType = types.Universe.Lookup("error").Type().Underlying().(*types.Interface)

var Analyzer = &analysis.Analyzer{
	Name: "errwrap",
	Doc:  "requires %w for every error formatted by fmt.Errorf",
	Run:  run,
}

func run(pass *analysis.Pass) (any, error) {
	scope.EachFile(pass, func(file *ast.File, _ bool) {
		ast.Inspect(file, func(n ast.Node) bool {
			call, ok := n.(*ast.CallExpr)
			if !ok || len(call.Args) < 2 {
				return true
			}
			if pkg, name := scope.Callee(pass, call); pkg != "fmt" || name != "Errorf" {
				return true
			}
			tv := pass.TypesInfo.Types[call.Args[0]]
			if tv.Value == nil || tv.Value.Kind() != constant.String {
				pass.Reportf(call.Args[0].Pos(), "fmt.Errorf format must be a constant")
				return true
			}
			verbs := parseVerbs(constant.StringVal(tv.Value))
			for i, arg := range call.Args[1:] {
				t := pass.TypesInfo.TypeOf(arg)
				if t == nil || !types.Implements(t, errorType) {
					continue
				}
				if i >= len(verbs) || verbs[i] != 'w' {
					pass.Reportf(arg.Pos(), "error formatted without %%w")
				}
			}
			return true
		})
	})
	return nil, nil
}

func parseVerbs(format string) []rune {
	var verbs []rune
	runes := []rune(format)
	for i := 0; i < len(runes); i++ {
		if runes[i] != '%' {
			continue
		}
		i++
		for i < len(runes) && isFlag(runes[i]) {
			if runes[i] == '*' {
				verbs = append(verbs, '*')
			}
			i++
		}
		if i < len(runes) && runes[i] != '%' {
			verbs = append(verbs, runes[i])
		}
	}
	return verbs
}

func isFlag(r rune) bool {
	return r == '+' || r == '-' || r == '#' || r == ' ' || r == '0' || r == '.' || r == '*' || (r >= '1' && r <= '9')
}
