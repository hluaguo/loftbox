package main

import (
	"slices"
	"testing"
)

func TestWorkerEnvFollowsAvailableMemory(t *testing.T) {
	for _, tc := range []struct {
		name    string
		environ []string
		meminfo string
		want    []string
	}{
		{"roomy", nil, "MemTotal: 16000000 kB\nMemAvailable:    8000000 kB\n", []string{"VITEST_MAX_WORKERS=4"}},
		{"tight", nil, "MemTotal: 16000000 kB\nMemAvailable:    2000000 kB\n", []string{"VITEST_MAX_WORKERS=2"}},
		{"unknown", nil, "", []string{"VITEST_MAX_WORKERS=2"}},
		{"override", []string{"VITEST_MAX_WORKERS=9"}, "MemAvailable: 8000000 kB\n", []string{"VITEST_MAX_WORKERS=9"}},
	} {
		if got := workerEnv(tc.environ, vitestWorkers, tc.meminfo); !slices.Equal(got, tc.want) {
			t.Fatalf("%s: %q, want %q", tc.name, got, tc.want)
		}
	}
}
