package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"

	"loftbox/internal/shared/addr"
)

type slotInfo struct {
	Slot    int    `json:"slot"`
	TAP     string `json:"tap"`
	HostIP  string `json:"hostIP"`
	GuestIP string `json:"guestIP"`
	HostFwd int    `json:"hostFwd"`
	Unit    string `json:"unit"`
	MAC     string `json:"mac"`
}

func slotTable(n int) []slotInfo {
	out := make([]slotInfo, 0, n)
	for i := range n {
		s := addr.Slot(i)
		out = append(out, slotInfo{Slot: i, TAP: s.TAPName(), HostIP: s.HostIP().String(), GuestIP: s.GuestIP().String(), HostFwd: s.HostFwd().Port(), Unit: s.Unit(), MAC: s.MAC()})
	}
	return out
}

func runSlots(_ context.Context, e *env, args []string) error {
	fs := flag.NewFlagSet("slots", flag.ContinueOnError)
	n := fs.Int("n", addr.MaxSlots, "number of slots")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *n < 1 || *n > addr.MaxSlots {
		return fmt.Errorf("-n must be 1-%d", addr.MaxSlots)
	}
	enc := json.NewEncoder(e.stdout)
	enc.SetIndent("", "  ")
	return enc.Encode(slotTable(*n))
}
