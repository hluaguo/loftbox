package slotvm

import (
	"bufio"
	"fmt"
	"os"
	"strconv"
	"strings"
)

type Memory interface {
	AvailableMiB() (int, error)
}

type ProcMeminfo struct {
	Path string
}

func (p ProcMeminfo) AvailableMiB() (int, error) {
	path := p.Path
	if path == "" {
		path = "/proc/meminfo"
	}
	f, err := os.Open(path)
	if err != nil {
		return 0, fmt.Errorf("open %s: %w", path, err)
	}
	defer f.Close()
	scan := bufio.NewScanner(f)
	for scan.Scan() {
		fields := strings.Fields(scan.Text())
		if len(fields) < 2 || fields[0] != "MemAvailable:" {
			continue
		}
		kb, err := strconv.ParseInt(fields[1], 10, 64)
		if err != nil {
			return 0, fmt.Errorf("parse MemAvailable %q: %w", fields[1], err)
		}
		return int(kb / 1024), nil
	}
	if err := scan.Err(); err != nil {
		return 0, fmt.Errorf("scan %s: %w", path, err)
	}
	return 0, fmt.Errorf("%s has no MemAvailable line", path)
}
