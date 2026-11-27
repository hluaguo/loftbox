package confinedfs_test

import (
	"testing"

	"golang.org/x/tools/go/analysis/analysistest"

	"loftbox/lint/vet/confinedfs"
)

func TestConfinedFS(t *testing.T) {
	analysistest.Run(t, analysistest.TestData(), confinedfs.Analyzer, "loftbox/internal/guest/loftd", "loftbox/internal/guest/setup")
}
