package secrettype

import (
	"go/ast"
	"go/types"
	"reflect"
	"strings"

	"golang.org/x/tools/go/analysis"

	"loftbox/lint/vet/scope"
)

const secretPkg = scope.Module + "/internal/shared/secret"

var Analyzer = &analysis.Analyzer{
	Name: "secrettype",
	Doc:  "bans secret.Value reaching strings, interfaces (fmt, logs, any) or JSON fields",
	Run:  run,
}

func run(pass *analysis.Pass) (any, error) {
	if scope.Normalize(pass.Pkg.Path()) == secretPkg {
		return nil, nil
	}
	c := checker{pass}
	scope.EachFile(pass, func(file *ast.File, _ bool) {
		ast.Inspect(file, c.visit)
	})
	return nil, nil
}

type checker struct{ pass *analysis.Pass }

func (c checker) visit(n ast.Node) bool {
	switch n := n.(type) {
	case *ast.CallExpr:
		c.call(n)
	case *ast.AssignStmt:
		if len(n.Lhs) == len(n.Rhs) {
			for i, rhs := range n.Rhs {
				c.flow(rhs, c.pass.TypesInfo.TypeOf(n.Lhs[i]))
			}
		}
	case *ast.ValueSpec:
		if n.Type != nil {
			for _, v := range n.Values {
				c.flow(v, c.pass.TypesInfo.TypeOf(n.Type))
			}
		}
	case *ast.CompositeLit:
		c.composite(n)
	case *ast.SendStmt:
		if ch, ok := c.pass.TypesInfo.TypeOf(n.Chan).Underlying().(*types.Chan); ok {
			c.flow(n.Value, ch.Elem())
		}
	case *ast.Field:
		c.field(n)
	case *ast.FuncDecl:
		if n.Body != nil {
			c.returns(n.Body, c.pass.TypesInfo.Defs[n.Name].Type().(*types.Signature))
		}
	case *ast.FuncLit:
		c.returns(n.Body, c.pass.TypesInfo.TypeOf(n).(*types.Signature))
	}
	return true
}

func (c checker) returns(body *ast.BlockStmt, sig *types.Signature) {
	ast.Inspect(body, func(n ast.Node) bool {
		switch n := n.(type) {
		case *ast.FuncLit:
			return false
		case *ast.ReturnStmt:
			if len(n.Results) == sig.Results().Len() {
				for i, r := range n.Results {
					c.flow(r, sig.Results().At(i).Type())
				}
			}
		}
		return true
	})
}

func (c checker) call(call *ast.CallExpr) {
	if tv, ok := c.pass.TypesInfo.Types[call.Fun]; ok && tv.IsType() {
		if len(call.Args) == 1 && isSecret(c.pass.TypesInfo.TypeOf(call.Args[0])) {
			c.pass.Reportf(call.Pos(), "secret.Value converted to %s", tv.Type)
		}
		return
	}
	sig, ok := c.pass.TypesInfo.TypeOf(call.Fun).Underlying().(*types.Signature)
	if !ok {
		return
	}
	params := sig.Params()
	for i, arg := range call.Args {
		var want types.Type
		switch {
		case sig.Variadic() && i >= params.Len()-1:
			want = params.At(params.Len() - 1).Type()
			if call.Ellipsis == 0 {
				want = want.(*types.Slice).Elem()
			}
		case i < params.Len():
			want = params.At(i).Type()
		}
		c.flow(arg, want)
	}
}

func (c checker) composite(lit *ast.CompositeLit) {
	switch t := c.pass.TypesInfo.TypeOf(lit).Underlying().(type) {
	case *types.Slice:
		c.elements(lit, t.Elem())
	case *types.Array:
		c.elements(lit, t.Elem())
	case *types.Map:
		for _, e := range lit.Elts {
			if kv, ok := e.(*ast.KeyValueExpr); ok {
				c.flow(kv.Key, t.Key())
				c.flow(kv.Value, t.Elem())
			}
		}
	case *types.Struct:
		for i, e := range lit.Elts {
			if kv, ok := e.(*ast.KeyValueExpr); ok {
				if v, ok := c.pass.TypesInfo.Uses[kv.Key.(*ast.Ident)].(*types.Var); ok {
					c.flow(kv.Value, v.Type())
				}
			} else if i < t.NumFields() {
				c.flow(e, t.Field(i).Type())
			}
		}
	}
}

func (c checker) elements(lit *ast.CompositeLit, elem types.Type) {
	for _, e := range lit.Elts {
		if kv, ok := e.(*ast.KeyValueExpr); ok {
			e = kv.Value
		}
		c.flow(e, elem)
	}
}

func (c checker) field(f *ast.Field) {
	if f.Tag == nil || !isSecret(c.pass.TypesInfo.TypeOf(f.Type)) {
		return
	}
	tag := reflect.StructTag(strings.Trim(f.Tag.Value, "`"))
	if name, ok := tag.Lookup("json"); ok && name != "-" {
		c.pass.Reportf(f.Pos(), "secret.Value field with a json tag")
	}
}

func (c checker) flow(expr ast.Expr, want types.Type) {
	if want == nil || !isSecret(c.pass.TypesInfo.TypeOf(expr)) {
		return
	}
	if types.IsInterface(want) {
		c.pass.Reportf(expr.Pos(), "secret.Value passed as %s: use a secret method that writes it to its sink", want)
	}
}

func isSecret(t types.Type) bool {
	if t == nil {
		return false
	}
	if p, ok := t.(*types.Pointer); ok {
		t = p.Elem()
	}
	named, ok := types.Unalias(t).(*types.Named)
	return ok && named.Obj().Pkg() != nil && scope.Normalize(named.Obj().Pkg().Path()) == secretPkg && named.Obj().Name() == "Value"
}
