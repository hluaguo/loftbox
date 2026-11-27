package gofmt_test

import (
	"testing"

	"golang.org/x/tools/go/analysis/analysistest"

	"loftbox/lint/vet/gofmt"
)

func TestGofmt(t *testing.T) {
	analysistest.Run(t, analysistest.TestData(), gofmt.Analyzer, "a", "b")
}
