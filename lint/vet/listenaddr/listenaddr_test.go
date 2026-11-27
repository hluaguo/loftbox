package listenaddr_test

import (
	"testing"

	"golang.org/x/tools/go/analysis/analysistest"

	"loftbox/lint/vet/listenaddr"
)

func TestListenAddr(t *testing.T) {
	analysistest.Run(t, analysistest.TestData(), listenaddr.Analyzer, "loftbox/internal/host/a", "loftbox/internal/shared/addr")
}
