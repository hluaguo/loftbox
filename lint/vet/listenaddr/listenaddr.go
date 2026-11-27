package listenaddr

import (
	"go/ast"
	"go/token"
	"regexp"
	"strconv"

	"golang.org/x/tools/go/analysis"

	"loftbox/lint/vet/scope"
)

var wildcard = regexp.MustCompile(`^(0\.0\.0\.0|::|\[::\])(:\d*)?$|^:\d+$`)

var listeners = map[string]map[string]bool{
	"net": {
		"Listen": true, "ListenPacket": true, "ListenTCP": true, "ListenUDP": true,
		"ListenUnix": true, "ListenUnixgram": true, "ListenIP": true, "ListenMulticastUDP": true,
		"(*ListenConfig).Listen": true, "(*ListenConfig).ListenPacket": true,
	},
	"net/http": {
		"ListenAndServe": true, "ListenAndServeTLS": true,
		"(*Server).ListenAndServe": true, "(*Server).ListenAndServeTLS": true,
	},
}

var Analyzer = &analysis.Analyzer{
	Name: "listenaddr",
	Doc:  "bans listeners not built by internal/shared/addr and wildcard listen literals",
	Run:  run,
}

func run(pass *analysis.Pass) (any, error) {
	owner := scope.InPackage(pass, "internal/shared/addr")
	scope.EachFile(pass, func(file *ast.File, _ bool) {
		ast.Inspect(file, func(n ast.Node) bool {
			switch n := n.(type) {
			case *ast.BasicLit:
				if n.Kind != token.STRING {
					return true
				}
				if s, err := strconv.Unquote(n.Value); err == nil && s != "" && wildcard.MatchString(s) {
					pass.Reportf(n.Pos(), "wildcard listen address %q: bind 127.0.0.1 or a TAP host address through internal/shared/addr", s)
				}
			}
			return true
		})
		if owner {
			return
		}
		scope.EachRef(pass, file, func(id *ast.Ident, pkg, name string) {
			if listeners[pkg][name] {
				pass.Reportf(id.Pos(), "%s.%s: listeners are built only by internal/shared/addr", pkg, name)
			}
		})
	})
	return nil, nil
}
