package boundaries_test

import (
	"testing"

	"golang.org/x/tools/go/analysis/analysistest"

	"loftbox/lint/vet/boundaries"
)

func TestBoundaries(t *testing.T) {
	analysistest.Run(t, analysistest.TestData(), boundaries.Analyzer, "loftbox/internal/host/a", "loftbox/internal/guest/a", "loftbox/gateway/a", "loftbox/internal/shared/a", "loftbox/cmd/loftd", "loftbox/cmd/loftbox")
}
