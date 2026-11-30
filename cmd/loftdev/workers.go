package main

import (
	"fmt"
	"os"
	"strconv"
	"strings"
)

const roomyHostKiB = 4 << 20

type workerLimit struct {
	variable string
	roomy    int
	tight    int
}

var (
	vitestWorkers  = workerLimit{variable: "VITEST_MAX_WORKERS", roomy: 4, tight: 2}
	browserWorkers = workerLimit{variable: "LOFTDEV_E2E_WORKERS", roomy: 2, tight: 1}
)

func workerEnv(environ []string, limit workerLimit, meminfo string) []string {
	for _, entry := range environ {
		if strings.HasPrefix(entry, limit.variable+"=") {
			return environ
		}
	}
	workers := limit.tight
	if availableKiB(meminfo) >= roomyHostKiB {
		workers = limit.roomy
	}
	return append(environ, fmt.Sprintf("%s=%d", limit.variable, workers))
}

func availableKiB(meminfo string) int {
	for line := range strings.Lines(meminfo) {
		fields := strings.Fields(line)
		if len(fields) < 2 || fields[0] != "MemAvailable:" {
			continue
		}
		if kib, err := strconv.Atoi(fields[1]); err == nil {
			return kib
		}
	}
	return 0
}

func hostMemory() string {
	raw, err := os.ReadFile("/proc/meminfo")
	if err != nil {
		return ""
	}
	return string(raw)
}
