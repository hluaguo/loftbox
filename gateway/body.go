package gateway

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
)

type field struct {
	key   string
	value json.RawMessage
}

type object struct{ fields []field }

func parseObject(data []byte) (*object, error) {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	tok, err := dec.Token()
	if err != nil {
		return nil, fmt.Errorf("request body: %w", err)
	}
	if d, ok := tok.(json.Delim); !ok || d != '{' {
		return nil, errors.New("request body must be a JSON object")
	}
	obj := &object{}
	seen := map[string]bool{}
	for dec.More() {
		tok, err := dec.Token()
		if err != nil {
			return nil, fmt.Errorf("request body: %w", err)
		}
		key := tok.(string)
		if seen[key] {
			return nil, fmt.Errorf("request body: duplicate field %q", key)
		}
		seen[key] = true
		var raw json.RawMessage
		if err := dec.Decode(&raw); err != nil {
			return nil, fmt.Errorf("request body field %q: %w", key, err)
		}
		obj.fields = append(obj.fields, field{key: key, value: raw})
	}
	if _, err := dec.Token(); err != nil {
		return nil, fmt.Errorf("request body: %w", err)
	}
	if _, err := dec.Token(); err == nil {
		return nil, errors.New("request body: trailing data")
	}
	return obj, nil
}

func (o *object) get(key string) (json.RawMessage, bool) {
	for _, f := range o.fields {
		if f.key == key {
			return f.value, true
		}
	}
	return nil, false
}

func (o *object) has(key string) bool {
	_, ok := o.get(key)
	return ok
}

func (o *object) set(key string, value json.RawMessage) {
	for i, f := range o.fields {
		if f.key == key {
			o.fields[i].value = value
			return
		}
	}
	o.fields = append(o.fields, field{key: key, value: value})
}

func (o *object) remove(key string) {
	for i, f := range o.fields {
		if f.key == key {
			o.fields = append(o.fields[:i], o.fields[i+1:]...)
			return
		}
	}
}

func (o *object) string(key string) (string, bool) {
	raw, ok := o.get(key)
	if !ok {
		return "", false
	}
	var s string
	if json.Unmarshal(raw, &s) != nil {
		return "", false
	}
	return s, true
}

func (o *object) truthy(key string) bool {
	raw, ok := o.get(key)
	return ok && bytes.Equal(bytes.TrimSpace(raw), []byte("true"))
}

func (o *object) bytes() []byte {
	var buf bytes.Buffer
	buf.WriteByte('{')
	for i, f := range o.fields {
		if i > 0 {
			buf.WriteByte(',')
		}
		key, _ := json.Marshal(f.key)
		buf.Write(key)
		buf.WriteByte(':')
		buf.Write(f.value)
	}
	buf.WriteByte('}')
	return buf.Bytes()
}
