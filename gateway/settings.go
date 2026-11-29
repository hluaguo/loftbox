package gateway

import (
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
)

type Period string

const (
	Daily   Period = "daily"
	Weekly  Period = "weekly"
	Monthly Period = "monthly"
	Never   Period = "never"
)

func (p Period) Start(now time.Time) time.Time {
	now = now.UTC()
	day := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	switch p {
	case Daily:
		return day
	case Weekly:
		return day.AddDate(0, 0, -((int(day.Weekday()) + 6) % 7))
	case Monthly:
		return time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC)
	}
	return time.Unix(0, 0).UTC()
}

func (p Period) Next(now time.Time) (time.Time, bool) {
	switch p {
	case Daily:
		return p.Start(now).AddDate(0, 0, 1), true
	case Weekly:
		return p.Start(now).AddDate(0, 0, 7), true
	case Monthly:
		return p.Start(now).AddDate(0, 1, 0), true
	}
	return time.Time{}, false
}

func (p Period) Valid() bool { return p == Daily || p == Weekly || p == Monthly || p == Never }

type HostedTool string

const (
	ToolWebSearch     HostedTool = "web_search"
	ToolWebFetch      HostedTool = "web_fetch"
	ToolCodeExecution HostedTool = "code_execution"
	ToolFileSearch    HostedTool = "file_search"
	ToolRemoteMCP     HostedTool = "remote_mcp"
)

var AllHostedTools = []HostedTool{
	ToolWebSearch,
	ToolWebFetch,
	ToolCodeExecution,
	ToolFileSearch,
	ToolRemoteMCP,
}

func (t HostedTool) Valid() bool {
	return slices.Contains(AllHostedTools, t)
}

func validateToolPrices(prices map[HostedTool]float64) error {
	for tool, price := range prices {
		if !tool.Valid() {
			return fmt.Errorf("unknown hosted tool %q", tool)
		}
		if price < 0 {
			return fmt.Errorf("hosted tool %s price %v is negative", tool, price)
		}
	}
	return nil
}

func hostedCost(counts map[HostedTool]int64, prices map[HostedTool]float64) float64 {
	var total float64
	for tool, n := range counts {
		if n > 0 {
			total += float64(n) * prices[tool]
		}
	}
	return total
}

type Defaults struct {
	Models             []string     `json:"models"`
	AllowedHostedTools []HostedTool `json:"allowedHostedTools,omitempty"`
	BudgetUSD          float64      `json:"budgetUsd"`
	HourlyLimitUSD     float64      `json:"hourlyLimitUsd,omitempty"`
	BudgetReset        Period       `json:"budgetReset"`
	RPM                int          `json:"rpm"`
}

func (d Defaults) validate() error {
	switch {
	case d.BudgetUSD < 0:
		return fmt.Errorf("default budget %v is negative", d.BudgetUSD)
	case d.HourlyLimitUSD < 0:
		return fmt.Errorf("default hourly limit %v is negative", d.HourlyLimitUSD)
	case !d.BudgetReset.Valid():
		return fmt.Errorf("budget reset %q is not daily, weekly, monthly or never", d.BudgetReset)
	case d.RPM <= 0:
		return fmt.Errorf("rpm %d must be positive", d.RPM)
	}
	for _, t := range d.AllowedHostedTools {
		if !t.Valid() {
			return fmt.Errorf("unknown hosted tool %q", t)
		}
	}
	return nil
}

type EgressMode string

const (
	Denylist  EgressMode = "denylist"
	Allowlist EgressMode = "allowlist"
)

type EgressRule struct {
	Host   string `json:"host"`
	Action string `json:"action"`
	Agent  string `json:"agent,omitempty"`
}

var egressAgentPattern = regexp.MustCompile(`^[a-z][a-z0-9-]{0,15}$`)

func validEgressAgent(name string) bool {
	return name == "" || name == "guest" || name == "terminal" || egressAgentPattern.MatchString(name)
}

type EgressPolicy struct {
	Mode  EgressMode   `json:"mode"`
	Rules []EgressRule `json:"rules"`
}

func (p EgressPolicy) unique() EgressPolicy {
	rules := make([]EgressRule, 0, len(p.Rules))
	seen := map[EgressRule]bool{}
	for _, rule := range p.Rules {
		if !seen[rule] {
			seen[rule] = true
			rules = append(rules, rule)
		}
	}
	p.Rules = rules
	return p
}

func (p EgressPolicy) Validate() error {
	if p.Mode != Denylist && p.Mode != Allowlist {
		return fmt.Errorf("egress mode %q is not denylist or allowlist", p.Mode)
	}
	for _, r := range p.Rules {
		host := strings.TrimPrefix(r.Host, "*.")
		if host == "" || strings.ContainsAny(host, "*/: ") || r.Host != strings.ToLower(r.Host) {
			return fmt.Errorf("egress rule host %q must be a lowercase host or *.domain", r.Host)
		}
		if r.Action != "allow" && r.Action != "deny" {
			return fmt.Errorf("egress rule %s: action %q is not allow or deny", r.Host, r.Action)
		}
		if !validEgressAgent(r.Agent) {
			return fmt.Errorf("egress rule %s: invalid agent %q", r.Host, r.Agent)
		}
	}
	return nil
}

func ProviderHosts(models []Model) []string {
	hosts := []string{}
	for _, m := range models {
		host := strings.TrimPrefix(strings.TrimPrefix(m.BaseURL, "https://"), "http://")
		if i := strings.IndexAny(host, "/:"); i >= 0 {
			host = host[:i]
		}
		if host != "" && host != "127.0.0.1" && !slices.Contains(hosts, host) {
			hosts = append(hosts, host)
		}
	}
	slices.Sort(hosts)
	return hosts
}
