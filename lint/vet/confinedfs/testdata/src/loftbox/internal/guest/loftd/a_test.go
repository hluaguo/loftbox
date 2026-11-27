package loftd

import (
	"os"
	"testing"
)

func TestF(t *testing.T) {
	_ = os.WriteFile(t.TempDir()+"/x", nil, 0o600)
}
