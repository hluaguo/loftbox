package secrettype_test

import (
	"testing"

	"golang.org/x/tools/go/analysis/analysistest"

	"loftbox/lint/vet/secrettype"
)

func TestSecretType(t *testing.T) {
	analysistest.Run(t, analysistest.TestData(), secrettype.Analyzer, "loftbox/internal/host/a", "loftbox/internal/shared/secret")
}
