package confinedfs

import (
	"go/ast"

	"golang.org/x/tools/go/analysis"

	"loftbox/lint/vet/scope"
)

var banned = map[string]map[string]bool{
	"os": {
		"Open": true, "OpenFile": true, "Create": true, "ReadFile": true, "WriteFile": true,
		"Remove": true, "RemoveAll": true, "Rename": true, "Stat": true, "Lstat": true,
		"Mkdir": true, "MkdirAll": true, "MkdirTemp": true, "CreateTemp": true, "ReadDir": true,
		"Chmod": true, "Chown": true, "Lchown": true, "Chtimes": true, "Link": true,
		"Symlink": true, "Readlink": true, "Truncate": true, "DirFS": true, "OpenRoot": true,
		"OpenInRoot": true, "CopyFS": true,
	},
	"io/ioutil":     {"ReadFile": true, "WriteFile": true, "ReadDir": true, "TempFile": true, "TempDir": true},
	"path/filepath": {"Walk": true, "WalkDir": true, "Glob": true, "EvalSymlinks": true},
	"net/http":      {"ServeFile": true, "ServeFileFS": true, "Dir": true, "FileServer": true},
	"io/fs":         {"(DirEntry).Info": true},
}

var bannedMethods = map[string]bool{"(*File).ReadDir": true, "(*File).Readdir": true}

var Analyzer = &analysis.Analyzer{
	Name: "confinedfs",
	Doc:  "bans direct filesystem calls in loftd; workspace access goes through internal/shared/confined",
	Run:  run,
}

func run(pass *analysis.Pass) (any, error) {
	if !scope.InPackage(pass, "internal/guest/loftd") {
		return nil, nil
	}
	scope.EachFile(pass, func(file *ast.File, test bool) {
		if test {
			return
		}
		scope.EachRef(pass, file, func(id *ast.Ident, pkg, name string) {
			if banned[pkg][name] || pkg == "os" && bannedMethods[name] {
				pass.Reportf(id.Pos(), "%s.%s in loftd: use internal/shared/confined", pkg, name)
			}
		})
	})
	return nil, nil
}
