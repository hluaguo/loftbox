package nosleep_test

import (
	"testing"

	"golang.org/x/tools/go/analysis/analysistest"

	"loftbox/lint/vet/nosleep"
)

func TestNoSleep(t *testing.T) {
	analysistest.Run(t, analysistest.TestData(), nosleep.Analyzer, "a")
}
