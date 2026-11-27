package nofatal_test

import (
	"testing"

	"golang.org/x/tools/go/analysis/analysistest"

	"loftbox/lint/vet/nofatal"
)

func TestNoFatal(t *testing.T) {
	analysistest.Run(t, analysistest.TestData(), nofatal.Analyzer, "a", "m")
}
