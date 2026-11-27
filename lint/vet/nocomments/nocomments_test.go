package nocomments_test

import (
	"testing"

	"golang.org/x/tools/go/analysis/analysistest"

	"loftbox/lint/vet/nocomments"
)

func TestNoComments(t *testing.T) {
	analysistest.Run(t, analysistest.TestData(), nocomments.Analyzer, "a")
}
