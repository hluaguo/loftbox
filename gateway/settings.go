package gateway

import (
	"fmt"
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

func (p Period) Valid() bool { return p == Daily || p == Weekly || p == Monthly || p == Never }

type Defaults struct {
	Models      []string `json:"models"`
	BudgetUSD   float64  `json:"budgetUsd"`
	BudgetReset Period   `json:"budgetReset"`
	RPM         int      `json:"rpm"`
}

func (d Defaults) validate() error {
	switch {
	case d.BudgetUSD < 0:
		return fmt.Errorf("default budget %v is negative", d.BudgetUSD)
	case !d.BudgetReset.Valid():
		return fmt.Errorf("budget reset %q is not daily, weekly, monthly or never", d.BudgetReset)
	case d.RPM <= 0:
		return fmt.Errorf("rpm %d must be positive", d.RPM)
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
}

type EgressPolicy struct {
	Mode  EgressMode   `json:"mode"`
	Rules []EgressRule `json:"rules"`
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
