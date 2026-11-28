package gateway

import "testing"

func FuzzPrepare(f *testing.F) {
	f.Add([]byte(`{"model":"m","stream":true,"messages":[]}`), false)
	f.Add([]byte(`{"model":"m","stream":true,"stream_options":null,"messages":[]}`), false)
	f.Add([]byte(`{"model":"m","stream":true,"stream_options":{"include_usage":true},"messages":[]}`), false)
	f.Add([]byte(`{"model":"m","stream":true,"max_tokens":1,"messages":[],"mcp_servers":[],"tools":[]}`), true)
	f.Add([]byte(`{"model":"m","input":"hi","tools":[{"type":"mcp","server_url":"https://x"}]}`), true)
	f.Fuzz(func(t *testing.T, body []byte, allow bool) {
		allowed := map[HostedTool]bool{}
		if allow {
			for _, tool := range AllHostedTools {
				allowed[tool] = true
			}
		}
		for _, api := range []API{Completions, Responses, Messages} {
			_, _ = prepare(api, body, allowed)
		}
	})
}
