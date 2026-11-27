package egressproxy

import (
	"encoding/json"
	"fmt"
	"os"
)

type FileConfig struct {
	Slots           int    `json:"slots"`
	GatewayControl  string `json:"gatewayControl"`
	TokenFile       string `json:"tokenFile"`
	IdentityKeyFile string `json:"identityKeyFile"`
	Audit           string `json:"audit"`
	SlotsDir        string `json:"slotsDir"`
	Loopback        string `json:"loopback,omitempty"`
	LoopbackSlot    *int   `json:"loopbackSlot,omitempty"`
}

func LoadConfig(path string) (FileConfig, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return FileConfig{}, fmt.Errorf("read config: %w", err)
	}
	var c FileConfig
	if err := json.Unmarshal(data, &c); err != nil {
		return FileConfig{}, fmt.Errorf("%s: %w", path, err)
	}
	if c.Slots <= 0 || c.Slots > 254 {
		return FileConfig{}, fmt.Errorf("%s: slots %d must be 1-254", path, c.Slots)
	}
	return c, nil
}
