package tenantid_test

import (
	"testing"

	"golang.org/x/tools/go/analysis/analysistest"

	"loftbox/lint/vet/tenantid"
)

func TestTenantID(t *testing.T) {
	analysistest.Run(t, analysistest.TestData(), tenantid.Analyzer, "loftbox/internal/host/a", "loftbox/internal/guest/b", "loftbox/gateway/c")
}
