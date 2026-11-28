package gofmt

import (
	"bytes"
	"go/format"
	"os"

	"golang.org/x/tools/go/analysis"
)

var Analyzer = &analysis.Analyzer{
	Name: "gofmt",
	Doc:  "requires gofmt-formatted source",
	Run:  run,
}

func run(pass *analysis.Pass) (any, error) {
	for _, file := range pass.Files {
		name := pass.Fset.File(file.Pos()).Name()
		read := pass.ReadFile
		if read == nil {
			read = os.ReadFile
		}
		src, err := read(name)
		if err != nil {
			return nil, err
		}
		formatted, err := format.Source(src)
		if err != nil || !bytes.Equal(src, formatted) {
			pass.Reportf(file.Package, "file is not gofmt-formatted: run gofmt -w")
		}
	}
	return nil, nil
}
