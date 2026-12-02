package portal

import (
	"regexp"
)

type SignInMode string

const (
	SignInGateway SignInMode = "gateway"
	SignInUser    SignInMode = "user"
)

func (m SignInMode) Valid() bool {
	return m == SignInGateway || m == SignInUser
}

var agentNamePattern = regexp.MustCompile(`^[a-z][a-z0-9-]{0,15}$`)

func ValidAgentName(name string) bool {
	return name != "guest" && name != "terminal" && agentNamePattern.MatchString(name)
}

type AgentConfig struct {
	Label       string     `json:"label"`
	SignInHosts []string   `json:"signInHosts,omitempty"`
	SignIn      SignInMode `json:"signIn,omitempty"`
}
