package nocomments

import (
	"go/ast"
	"regexp"

	"golang.org/x/tools/go/analysis"
)

var allowed = regexp.MustCompile(`^(//go:build \S|//go:embed \S|// Code generated .* DO NOT EDIT\.$)`)

var Analyzer = &analysis.Analyzer{
	Name: "nocomments",
	Doc:  "bans comments except //go:build, //go:embed and generated-code headers",
	Run:  run,
}

func run(pass *analysis.Pass) (any, error) {
	for _, file := range pass.Files {
		if ast.IsGenerated(file) {
			continue
		}
		for _, group := range file.Comments {
			for _, c := range group.List {
				if !allowed.MatchString(c.Text) {
					pass.Reportf(c.Pos(), "comments are banned: rename, split or delete instead")
				}
			}
		}
	}
	return nil, nil
}
