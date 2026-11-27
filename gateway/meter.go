package gateway

import (
	"bufio"
	"bytes"
	"encoding/json"
	"io"
)

type Usage struct {
	In         int64
	Out        int64
	CacheRead  int64
	CacheWrite int64
}

func (u Usage) Total() int64 { return u.In + u.Out + u.CacheRead + u.CacheWrite }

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

type anthropicUsage struct {
	InputTokens              *int64 `json:"input_tokens"`
	OutputTokens             *int64 `json:"output_tokens"`
	CacheCreationInputTokens *int64 `json:"cache_creation_input_tokens"`
	CacheReadInputTokens     *int64 `json:"cache_read_input_tokens"`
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
}

type meter struct {
	api       API
	usage     Usage
	seen      bool
	dropUsage bool
}

func (m *meter) body(data []byte) {
	switch m.api {
	case Messages:
		var b struct {
			Usage *anthropicUsage `json:"usage"`
		}
		if json.Unmarshal(data, &b) == nil && b.Usage != nil {
			b.Usage.apply(&m.usage)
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
			Response *struct {
				Usage *openAIUsage `json:"usage"`
			} `json:"response"`
		}
		if json.Unmarshal(data, &r) == nil && r.Response != nil && r.Response.Usage != nil {
			m.usage = r.Response.Usage.normalize()
			m.seen = true
		}
	case Messages:
		var e struct {
			Type    string `json:"type"`
			Message *struct {
				Usage *anthropicUsage `json:"usage"`
			} `json:"message"`
			Usage *anthropicUsage `json:"usage"`
		}
		if json.Unmarshal(data, &e) != nil {
			return false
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
