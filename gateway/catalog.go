package gateway

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"path"
	"slices"
	"strings"
	"unicode/utf8"
)

//go:embed prices.json
var embeddedPrices []byte

type Tier struct {
	InputTokensAbove int64   `json:"inputTokensAbove"`
	Input            float64 `json:"input"`
	Output           float64 `json:"output"`
	CacheRead        float64 `json:"cacheRead"`
	CacheWrite       float64 `json:"cacheWrite"`
}

type Cost struct {
	Input      float64 `json:"input"`
	Output     float64 `json:"output"`
	CacheRead  float64 `json:"cacheRead"`
	CacheWrite float64 `json:"cacheWrite"`
	Tiers      []Tier  `json:"tiers,omitempty"`
}

func (c Cost) USD(u Usage) float64 {
	rate := Tier{Input: c.Input, Output: c.Output, CacheRead: c.CacheRead, CacheWrite: c.CacheWrite}
	prompt := u.In + u.CacheRead + u.CacheWrite
	for _, t := range c.Tiers {
		if prompt > t.InputTokensAbove {
			rate = t
		}
	}
	return (float64(u.In)*rate.Input + float64(u.Out)*rate.Output + float64(u.CacheRead)*rate.CacheRead + float64(u.CacheWrite)*rate.CacheWrite) / 1e6
}

const (
	MaxModelNameRunes        = 60
	MaxModelDescriptionRunes = 200
)

type Model struct {
	ID            string `json:"id"`
	Provider      string `json:"provider"`
	API           API    `json:"api"`
	BaseURL       string `json:"baseUrl"`
	Name          string `json:"name,omitempty"`
	Description   string `json:"description,omitempty"`
	Cost          *Cost  `json:"cost,omitempty"`
	ContextWindow int64  `json:"contextWindow"`
	MaxTokens     int64  `json:"maxTokens"`

	Capabilities *Capabilities `json:"capabilities,omitempty"`
}

type Capabilities struct {
	Reasoning        *bool                      `json:"reasoning,omitempty"`
	Input            []string                   `json:"input,omitempty"`
	ThinkingLevelMap map[string]*string         `json:"thinkingLevelMap,omitempty"`
	Compat           map[string]json.RawMessage `json:"compat,omitempty"`
}

func (m Model) inherit(base Model) Model {
	if m.Capabilities == nil && m.Provider == base.Provider && m.API == base.API {
		m.Capabilities = base.Capabilities
	}
	return m
}

func (m Model) labeled() Model {
	m.Name = strings.TrimSpace(m.Name)
	m.Description = strings.TrimSpace(m.Description)
	return m
}

func (m Model) label() string {
	if name := strings.TrimSpace(m.Name); name != "" {
		return name
	}
	return m.ID
}

func (m Model) about() string { return strings.TrimSpace(m.Description) }

func (m Model) validate() error {
	switch {
	case m.ID == "" || m.Provider == "":
		return errors.New("model needs an id and a provider")
	case !m.API.Valid():
		return fmt.Errorf("model %s: api %q is not served", m.ID, m.API)
	case !strings.HasPrefix(m.BaseURL, "https://") && !strings.HasPrefix(m.BaseURL, "http://"):
		return fmt.Errorf("model %s: baseUrl %q must be an http(s) URL", m.ID, m.BaseURL)
	case utf8.RuneCountInString(m.Name) > MaxModelNameRunes || strings.ContainsAny(m.Name, "\r\n"):
		return fmt.Errorf("model %s: name must be one line of at most %d characters", m.ID, MaxModelNameRunes)
	case utf8.RuneCountInString(m.Description) > MaxModelDescriptionRunes || strings.ContainsAny(m.Description, "\r\n"):
		return fmt.Errorf("model %s: description must be one line of at most %d characters", m.ID, MaxModelDescriptionRunes)
	}
	if m.Capabilities != nil {
		for _, kind := range m.Capabilities.Input {
			if kind != "text" && kind != "image" {
				return fmt.Errorf("model %s: input %q is not text or image", m.ID, kind)
			}
		}
	}
	if m.Cost == nil {
		return nil
	}
	if m.Cost.Input < 0 || m.Cost.Output < 0 || m.Cost.CacheRead < 0 || m.Cost.CacheWrite < 0 {
		return fmt.Errorf("model %s: negative price", m.ID)
	}
	above := int64(-1)
	for _, t := range m.Cost.Tiers {
		if t.InputTokensAbove <= above {
			return fmt.Errorf("model %s: tier %d is not above %d", m.ID, t.InputTokensAbove, above)
		}
		if t.Input < 0 || t.Output < 0 || t.CacheRead < 0 || t.CacheWrite < 0 {
			return fmt.Errorf("model %s: tier %d has a negative price", m.ID, t.InputTokensAbove)
		}
		above = t.InputTokensAbove
	}
	return nil
}

type Prices struct {
	GeneratedFrom string  `json:"generatedFrom"`
	Models        []Model `json:"models"`
}

func LoadPrices(data []byte) (Prices, error) {
	var p Prices
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&p); err != nil {
		return Prices{}, fmt.Errorf("prices.json: %w", err)
	}
	for _, m := range p.Models {
		if err := m.validate(); err != nil {
			return Prices{}, fmt.Errorf("prices.json: %w", err)
		}
		if m.Cost == nil {
			return Prices{}, fmt.Errorf("prices.json: model %s has no price", m.ID)
		}
	}
	return p, nil
}

func EmbeddedPrices() (Prices, error) { return LoadPrices(embeddedPrices) }

type piaiModel struct {
	Type          string `json:"type"`
	ID            string `json:"id"`
	API           API    `json:"api"`
	Provider      string `json:"provider"`
	BaseURL       string `json:"baseUrl"`
	Cost          *Cost  `json:"cost"`
	ContextWindow int64  `json:"contextWindow"`
	MaxTokens     int64  `json:"maxTokens"`
}

func GeneratePrices(data fs.FS, version string) ([]byte, error) {
	files, err := fs.Glob(data, "*.json")
	if err != nil {
		return nil, fmt.Errorf("list pi-ai provider data: %w", err)
	}
	if len(files) == 0 {
		return nil, errors.New("no pi-ai provider data files")
	}
	out := Prices{GeneratedFrom: "@earendil-works/pi-ai@" + version}
	for _, name := range files {
		if strings.HasPrefix(path.Base(name), ".") {
			continue
		}
		raw, err := fs.ReadFile(data, name)
		if err != nil {
			return nil, fmt.Errorf("read %s: %w", name, err)
		}
		var groups map[string]map[string]piaiModel
		if err := json.Unmarshal(raw, &groups); err != nil {
			return nil, fmt.Errorf("%s: %w", path.Base(name), err)
		}
		for api, models := range groups {
			if !API(api).Valid() {
				continue
			}
			for _, m := range models {
				if m.Type != "chat" || m.Cost == nil {
					continue
				}
				model := Model{ID: m.ID, Provider: m.Provider, API: m.API, BaseURL: m.BaseURL, Cost: m.Cost, ContextWindow: m.ContextWindow, MaxTokens: m.MaxTokens}
				if model.validate() == nil {
					out.Models = append(out.Models, model)
				}
			}
		}
	}
	slices.SortFunc(out.Models, func(a, b Model) int {
		return strings.Compare(a.Provider+"\x00"+a.ID, b.Provider+"\x00"+b.ID)
	})
	data2, err := json.MarshalIndent(out, "", "  ")
	if err != nil {
		return nil, fmt.Errorf("encode prices: %w", err)
	}
	return append(data2, '\n'), nil
}
