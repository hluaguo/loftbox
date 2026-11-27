package errwrap_test

import (
	"testing"

	"golang.org/x/tools/go/analysis/analysistest"

	"loftbox/lint/vet/errwrap"
)

func TestErrWrap(t *testing.T) {
	analysistest.Run(t, analysistest.TestData(), errwrap.Analyzer, "a")
}
