//go:build !linux

package acp

import "os"

// The guest's inode and change-time fingerprint is Linux-specific.
func sameSummaryFile(_, _ os.FileInfo) bool { return false }
