package gateway

import (
	"bufio"
	"bytes"
	"encoding/json"
	"io"
)

type Usage struct {
	In          int64
	Out         int64
	CacheRead   int64
	CacheWrite  int64
	HostedTools map[HostedTool]int64
}

func (u Usage) Total() int64 { return u.In + u.Out + u.CacheRead + u.CacheWrite }

func (u *Usage) setHostedMax(tool HostedTool, n int64) {
	if n <= 0 {
		return
	}
	if u.HostedTools == nil {
		u.HostedTools = map[HostedTool]int64{}
	}
	if n > u.HostedTools[tool] {
		u.HostedTools[tool] = n
	}
}

func (u *Usage) addHosted(tool HostedTool, n int64) {
	if n <= 0 {
		return
	}
	if u.HostedTools == nil {
		u.HostedTools = map[HostedTool]int64{}
	}
	u.HostedTools[tool] += n
}

type openAIUsage struct {
	PromptTokens        int64 `json:"prompt_tokens"`
	CompletionTokens    int64 `json:"completion_tokens"`
	PromptTokensDetails struct {
		CachedTokens int64 `json:"cached_tokens"`
	} `json:"prompt_tokens_details"`
	InputTokens        int64 `json:"input_tokens"`
	OutputTokens       int64 `json:"output_tokens"`
	InputTokensDetails struct {
		CachedTokens int64 `json:"cached_tokens"`
	} `json:"input_tokens_details"`
}

func (u openAIUsage) normalize() Usage {
	prompt, cached := u.PromptTokens, u.PromptTokensDetails.CachedTokens
	out := u.CompletionTokens
	if u.InputTokens > 0 || u.OutputTokens > 0 {
		prompt, cached, out = u.InputTokens, u.InputTokensDetails.CachedTokens, u.OutputTokens
	}
	cached = min(cached, prompt)
	return Usage{In: prompt - cached, Out: out, CacheRead: cached}
}

var anthropicServerTools = map[string]HostedTool{
	"web_search_requests":     ToolWebSearch,
	"web_fetch_requests":      ToolWebFetch,
	"code_execution_requests": ToolCodeExecution,
	"file_search_requests":    ToolFileSearch,
	"mcp_requests":            ToolRemoteMCP,
	"remote_mcp_requests":     ToolRemoteMCP,
}

var openAIOutputTools = map[string]HostedTool{
	"web_search_call":       ToolWebSearch,
	"web_fetch_call":        ToolWebFetch,
	"code_interpreter_call": ToolCodeExecution,
	"file_search_call":      ToolFileSearch,
	"mcp_call":              ToolRemoteMCP,
}

type anthropicUsage struct {
	InputTokens              *int64           `json:"input_tokens"`
	OutputTokens             *int64           `json:"output_tokens"`
	CacheCreationInputTokens *int64           `json:"cache_creation_input_tokens"`
	CacheReadInputTokens     *int64           `json:"cache_read_input_tokens"`
	ServerToolUse            map[string]int64 `json:"server_tool_use"`
}

func (u anthropicUsage) apply(to *Usage) {
	for _, f := range []struct {
		src *int64
		dst *int64
	}{
		{u.InputTokens, &to.In},
		{u.OutputTokens, &to.Out},
		{u.CacheCreationInputTokens, &to.CacheWrite},
		{u.CacheReadInputTokens, &to.CacheRead},
	} {
		if f.src != nil {
			*f.dst = *f.src
		}
	}
	for k, n := range u.ServerToolUse {
		if tool, ok := anthropicServerTools[k]; ok {
			to.setHostedMax(tool, n)
		}
	}
}

type outputItem struct {
	Type string `json:"type"`
}

func countOutputItems(items []outputItem, to *Usage) {
	counts := map[HostedTool]int64{}
	for _, it := range items {
		if tool, ok := openAIOutputTools[it.Type]; ok {
			counts[tool]++
		}
	}
	for tool, n := range counts {
		to.addHosted(tool, n)
	}
}

type meter struct {
	api          API
	usage        Usage
	seen         bool
	dropUsage    bool
	webSearchOpt bool
	mcpBlocks    int64
}

func (m *meter) finalize(status int) {
	if m.webSearchOpt && status >= 200 && status < 300 {
		m.usage.setHostedMax(ToolWebSearch, 1)
	}
}

func (m *meter) body(data []byte) {
	switch m.api {
	case Messages:
		var b struct {
			Usage   *anthropicUsage `json:"usage"`
			Content []outputItem    `json:"content"`
		}
		if json.Unmarshal(data, &b) == nil {
			if b.Usage != nil {
				b.Usage.apply(&m.usage)
				m.seen = true
			}
			for _, block := range b.Content {
				if block.Type == "mcp_tool_use" {
					m.mcpBlocks++
				}
			}
			m.usage.setHostedMax(ToolRemoteMCP, m.mcpBlocks)
		}
	case Responses:
		var b struct {
			Usage  *openAIUsage `json:"usage"`
			Output []outputItem `json:"output"`
		}
		if json.Unmarshal(data, &b) == nil && b.Usage != nil {
			m.usage = b.Usage.normalize()
			countOutputItems(b.Output, &m.usage)
			m.seen = true
		}
	default:
		var b struct {
			Usage *openAIUsage `json:"usage"`
		}
		if json.Unmarshal(data, &b) == nil && b.Usage != nil {
			m.usage = b.Usage.normalize()
			m.seen = true
		}
	}
}

func (m *meter) event(data []byte) (drop bool) {
	switch m.api {
	case Completions:
		var c struct {
			Choices []json.RawMessage `json:"choices"`
			Usage   *openAIUsage      `json:"usage"`
		}
		if json.Unmarshal(data, &c) != nil || c.Usage == nil {
			return false
		}
		m.usage = c.Usage.normalize()
		m.seen = true
		return m.dropUsage && len(c.Choices) == 0
	case Responses:
		var r struct {
			Type     string `json:"type"`
			Response *struct {
				Usage  *openAIUsage `json:"usage"`
				Output []outputItem `json:"output"`
			} `json:"response"`
		}
		if json.Unmarshal(data, &r) == nil && r.Response != nil && r.Response.Usage != nil {
			m.usage = r.Response.Usage.normalize()
			countOutputItems(r.Response.Output, &m.usage)
			m.seen = true
		}
	case Messages:
		var e struct {
			Type    string `json:"type"`
			Message *struct {
				Usage *anthropicUsage `json:"usage"`
			} `json:"message"`
			ContentBlock *outputItem     `json:"content_block"`
			Usage        *anthropicUsage `json:"usage"`
		}
		if json.Unmarshal(data, &e) != nil {
			return false
		}
		if e.ContentBlock != nil && e.ContentBlock.Type == "mcp_tool_use" {
			m.mcpBlocks++
			m.usage.setHostedMax(ToolRemoteMCP, m.mcpBlocks)
		}
		if e.Message != nil && e.Message.Usage != nil {
			e.Message.Usage.apply(&m.usage)
			m.seen = true
		}
		if e.Usage != nil {
			e.Usage.apply(&m.usage)
			m.seen = true
		}
	}
	return false
}

func (m *meter) stream(src io.Reader, dst io.Writer, flush func()) error {
	r := bufio.NewReaderSize(src, 64<<10)
	var event bytes.Buffer
	var data bytes.Buffer
	for {
		line, err := r.ReadBytes('\n')
		if len(line) > 0 {
			event.Write(line)
			trimmed := bytes.TrimRight(line, "\r\n")
			if payload, ok := bytes.CutPrefix(trimmed, []byte("data:")); ok {
				if data.Len() > 0 {
					data.WriteByte('\n')
				}
				data.Write(bytes.TrimPrefix(payload, []byte(" ")))
			}
			if len(trimmed) == 0 {
				if werr := m.emit(&event, &data, dst, flush); werr != nil {
					return werr
				}
			}
		}
		if err == io.EOF {
			return m.emit(&event, &data, dst, flush)
		}
		if err != nil {
			return err
		}
	}
}

func (m *meter) emit(event, data *bytes.Buffer, dst io.Writer, flush func()) error {
	defer event.Reset()
	defer data.Reset()
	if event.Len() == 0 {
		return nil
	}
	if data.Len() > 0 && !bytes.Equal(data.Bytes(), []byte("[DONE]")) && m.event(data.Bytes()) {
		return nil
	}
	if _, err := dst.Write(event.Bytes()); err != nil {
		return err
	}
	flush()
	return nil
}
