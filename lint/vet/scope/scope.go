package scope

import (
	"go/ast"
	"go/types"
	"strings"

	"golang.org/x/tools/go/analysis"
	"golang.org/x/tools/go/types/typeutil"
)

const Module = "loftbox"

func Normalize(path string) string {
	if i := strings.IndexByte(path, ' '); i >= 0 {
		path = path[:i]
	}
	return strings.TrimSuffix(path, "_test")
}

func Under(path, area string) bool {
	p := Normalize(path)
	root := Module + "/" + area
	return p == root || strings.HasPrefix(p, root+"/")
}

func Local(path string) bool {
	p := Normalize(path)
	return strings.HasPrefix(p, Module+"/") && !strings.HasPrefix(p, Module+"/lint")
}

func InPackage(pass *analysis.Pass, area string) bool {
	return Under(pass.Pkg.Path(), area)
}

func IsMain(pass *analysis.Pass) bool {
	return pass.Pkg.Name() == "main"
}

func IsTestFile(pass *analysis.Pass, file *ast.File) bool {
	return strings.HasSuffix(pass.Fset.File(file.Pos()).Name(), "_test.go")
}

func Callee(pass *analysis.Pass, call *ast.CallExpr) (pkg, name string) {
	return ObjName(typeutil.Callee(pass.TypesInfo, call))
}

func ObjName(obj types.Object) (pkg, name string) {
	if obj == nil || obj.Pkg() == nil {
		return "", ""
	}
	if fn, ok := obj.(*types.Func); ok {
		if recv := fn.Signature().Recv(); recv != nil {
			return fn.Pkg().Path(), "(" + TypeName(recv.Type()) + ")." + fn.Name()
		}
	}
	return obj.Pkg().Path(), obj.Name()
}

func EachRef(pass *analysis.Pass, file *ast.File, visit func(id *ast.Ident, pkg, name string)) {
	ast.Inspect(file, func(n ast.Node) bool {
		id, ok := n.(*ast.Ident)
		if !ok {
			return true
		}
		switch obj := pass.TypesInfo.Uses[id].(type) {
		case *types.Func, *types.TypeName:
			pkg, name := ObjName(obj)
			visit(id, pkg, name)
		}
		return true
	})
}

func TypeName(t types.Type) string {
	star := ""
	if p, ok := t.(*types.Pointer); ok {
		star = "*"
		t = p.Elem()
	}
	if n, ok := t.(*types.Named); ok {
		return star + n.Obj().Name()
	}
	if a, ok := t.(*types.Alias); ok {
		return star + a.Obj().Name()
	}
	return star + t.String()
}

func IsBuiltin(pass *analysis.Pass, call *ast.CallExpr, name string) bool {
	id, ok := ast.Unparen(call.Fun).(*ast.Ident)
	if !ok || id.Name != name {
		return false
	}
	_, builtin := pass.TypesInfo.Uses[id].(*types.Builtin)
	return builtin
}

func EachFile(pass *analysis.Pass, visit func(file *ast.File, test bool)) {
	for _, file := range pass.Files {
		if ast.IsGenerated(file) {
			continue
		}
		visit(file, IsTestFile(pass, file))
	}
}
