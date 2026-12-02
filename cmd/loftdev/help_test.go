package main

import (
	"strings"
	"testing"
)

func TestUsageListsEveryCommandWithPurpose(t *testing.T) {
	got := usage()
	for name, c := range commands {
		if !strings.Contains(got, c.usage) || !strings.Contains(got, c.purpose) {
			t.Fatalf("usage is missing %s: %q", name, got)
		}
	}
}

func TestHelpForCommand(t *testing.T) {
	c := commands["lint"]
	got := helpFor(c)
	if !strings.Contains(got, "usage: loftdev "+c.usage) || !strings.Contains(got, c.purpose) {
		t.Fatalf("help: %q", got)
	}
}
