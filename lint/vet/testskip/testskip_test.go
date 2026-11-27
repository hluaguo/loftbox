package testskip_test

import (
	"testing"

	"golang.org/x/tools/go/analysis/analysistest"

	"loftbox/lint/vet/testskip"
)

func TestTestSkip(t *testing.T) {
	analysistest.Run(t, analysistest.TestData(), testskip.Analyzer, "a")
}
