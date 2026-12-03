package gateway

import (
	"bytes"
	"io"
	"strings"
	"testing"
)

// Model servers stream text in small deltas and send usage at the end.
func BenchmarkMeterStream(b *testing.B) {
	for _, tc := range []struct {
		api          API
		delta, usage string
	}{
		{Completions, `{"id":"chatcmpl-123","object":"chat.completion.chunk","model":"example","choices":[{"index":0,"delta":{"content":" next"},"finish_reason":null}]}`, `{"choices":[],"usage":{"prompt_tokens":120,"completion_tokens":1000}}`},
		{Responses, `{"type":"response.output_text.delta","item_id":"msg_123","output_index":0,"content_index":0,"delta":" next"}`, `{"type":"response.completed","response":{"usage":{"input_tokens":120,"output_tokens":1000}}}`},
		{Messages, `{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":" next"}}`, `{"type":"message_delta","usage":{"output_tokens":1000}}`},
	} {
		b.Run(string(tc.api), func(b *testing.B) {
			stream := []byte(strings.Repeat("data: "+tc.delta+"\n\n", 1000) + "data: " + tc.usage + "\n\n")
			b.ReportAllocs()
			b.SetBytes(int64(len(stream)))
			for b.Loop() {
				m := meter{api: tc.api}
				if err := m.stream(bytes.NewReader(stream), io.Discard, func() {}); err != nil || m.usage.Out != 1000 {
					b.Fatalf("usage %+v, error %v", m.usage, err)
				}
			}
		})
	}
}
