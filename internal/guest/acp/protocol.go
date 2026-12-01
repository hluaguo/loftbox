package acp

import (
	"encoding/json"
	"fmt"
)

const ProtocolVersion = 1

type RPCError struct {
	Code    int             `json:"code"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data,omitempty"`
}

func (e *RPCError) Error() string {
	return fmt.Sprintf("acp rpc %d: %s", e.Code, e.Message)
}

type rpcMessage struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method,omitempty"`
	Params  json.RawMessage `json:"params,omitempty"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *RPCError       `json:"error,omitempty"`
}

type Implementation struct {
	Name    string `json:"name"`
	Title   string `json:"title,omitempty"`
	Version string `json:"version"`
}

type FSCapabilities struct {
	ReadTextFile  bool `json:"readTextFile"`
	WriteTextFile bool `json:"writeTextFile"`
}

type AuthCapabilities struct {
	Terminal bool `json:"terminal"`
}

type ElicitationURLCapabilities struct{}

type ElicitationCapabilities struct {
	URL *ElicitationURLCapabilities `json:"url,omitempty"`
}

type ClientCapabilities struct {
	FS          FSCapabilities           `json:"fs"`
	Terminal    bool                     `json:"terminal"`
	Auth        AuthCapabilities         `json:"auth"`
	Elicitation *ElicitationCapabilities `json:"elicitation,omitempty"`
}

type CreateElicitationParams struct {
	Mode          string `json:"mode"`
	Message       string `json:"message"`
	ElicitationID string `json:"elicitationId,omitempty"`
	URL           string `json:"url,omitempty"`
	SessionID     string `json:"sessionId,omitempty"`
}

type CreateElicitationResult struct {
	Action string `json:"action"`
}

type CompleteElicitationNotification struct {
	ElicitationID string `json:"elicitationId"`
}

type InitializeParams struct {
	ProtocolVersion    int                `json:"protocolVersion"`
	ClientCapabilities ClientCapabilities `json:"clientCapabilities"`
	ClientInfo         Implementation     `json:"clientInfo"`
}

type AgentCapabilityMeta struct {
	LoftboxAccount bool `json:"loftboxAccount,omitempty"`
}

type AgentCapabilities struct {
	Meta                AgentCapabilityMeta `json:"_meta,omitempty"`
	LoadSession         bool                `json:"loadSession"`
	PromptCapabilities  json.RawMessage     `json:"promptCapabilities,omitempty"`
	McpCapabilities     json.RawMessage     `json:"mcpCapabilities,omitempty"`
	SessionCapabilities SessionCapabilities `json:"sessionCapabilities,omitempty"`
}

type SessionCapabilities struct {
	List *struct{} `json:"list,omitempty"`
}

type ListSessionsParams struct {
	Cwd    string `json:"cwd"`
	Cursor string `json:"cursor,omitempty"`
}

type SessionInfo struct {
	SessionID string `json:"sessionId"`
	Cwd       string `json:"cwd"`
	Title     string `json:"title,omitempty"`
	UpdatedAt string `json:"updatedAt,omitempty"`
}

type ListSessionsResult struct {
	Sessions   []SessionInfo `json:"sessions"`
	NextCursor string        `json:"nextCursor,omitempty"`
}

type AuthMethod struct {
	ID          string            `json:"id"`
	Name        string            `json:"name"`
	Description string            `json:"description,omitempty"`
	Type        string            `json:"type,omitempty"`
	Args        []string          `json:"args,omitempty"`
	Env         map[string]string `json:"env,omitempty"`
	Meta        json.RawMessage   `json:"_meta,omitempty"`
}

type InitializeResult struct {
	ProtocolVersion   int               `json:"protocolVersion"`
	AgentCapabilities AgentCapabilities `json:"agentCapabilities"`
	AuthMethods       []AuthMethod      `json:"authMethods,omitempty"`
	AgentInfo         *Implementation   `json:"agentInfo,omitempty"`
}

type AuthenticateParams struct {
	MethodID string `json:"methodId"`
}

type EnvVar struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

type McpServer struct {
	Name    string   `json:"name"`
	Command string   `json:"command"`
	Args    []string `json:"args"`
	Env     []EnvVar `json:"env"`
}

type NewSessionParams struct {
	Cwd        string      `json:"cwd"`
	McpServers []McpServer `json:"mcpServers"`
}

type NewSessionResult struct {
	SessionID     string            `json:"sessionId"`
	ConfigOptions []json.RawMessage `json:"configOptions,omitempty"`
	Modes         json.RawMessage   `json:"modes,omitempty"`
	Models        json.RawMessage   `json:"models,omitempty"`
}

type LoadSessionParams struct {
	SessionID  string      `json:"sessionId"`
	Cwd        string      `json:"cwd"`
	McpServers []McpServer `json:"mcpServers"`
}

type LoadSessionResult struct {
	ConfigOptions []json.RawMessage `json:"configOptions,omitempty"`
	Modes         json.RawMessage   `json:"modes,omitempty"`
	Models        json.RawMessage   `json:"models,omitempty"`
}

type PromptParams struct {
	SessionID string            `json:"sessionId"`
	Prompt    []json.RawMessage `json:"prompt"`
}

type PromptResult struct {
	StopReason string          `json:"stopReason"`
	Usage      json.RawMessage `json:"usage,omitempty"`
}

type CancelParams struct {
	SessionID string `json:"sessionId"`
}

type SetConfigOptionParams struct {
	SessionID string `json:"sessionId"`
	ConfigID  string `json:"configId"`
	Value     string `json:"value"`
}

type SetConfigOptionResult struct {
	ConfigOptions []json.RawMessage `json:"configOptions"`
}

type SetModeParams struct {
	SessionID string `json:"sessionId"`
	ModeID    string `json:"modeId"`
}

type SessionUpdateNotification struct {
	SessionID string          `json:"sessionId"`
	Update    json.RawMessage `json:"update"`
}

type PermissionOption struct {
	OptionID string `json:"optionId"`
	Name     string `json:"name"`
	Kind     string `json:"kind"`
}

type RequestPermissionParams struct {
	SessionID string             `json:"sessionId"`
	ToolCall  json.RawMessage    `json:"toolCall"`
	Options   []PermissionOption `json:"options"`
}

type PermissionOutcome struct {
	Outcome  string `json:"outcome"`
	OptionID string `json:"optionId,omitempty"`
}

type RequestPermissionResult struct {
	Outcome PermissionOutcome `json:"outcome"`
}
