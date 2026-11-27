package httpclient_test

import (
	"testing"

	"golang.org/x/tools/go/analysis/analysistest"

	"loftbox/lint/vet/httpclient"
)

func TestHTTPClient(t *testing.T) {
	analysistest.Run(t, analysistest.TestData(), httpclient.Analyzer, "loftbox/internal/host/a", "loftbox/internal/shared/httpx")
}
