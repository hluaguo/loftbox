package a

import (
	"fmt"
	"log/slog"

	"loftbox/internal/shared/secret"
)

type Config struct {
	Key   secret.Value `json:"key"` // want "secret.Value field with a json tag"
	Other secret.Value `json:"-"`
	Plain secret.Value
}

func sink(any) {}

func ret(v secret.Value) any {
	return v // want "secret.Value passed as any"
}

func F(v secret.Value, p *secret.Value) {
	fmt.Println(v) // want "secret.Value passed as any"
	fmt.Printf("%s", p) // want "secret.Value passed as any"
	slog.Info("k", "key", v) // want "secret.Value passed as any"
	sink(v) // want "secret.Value passed as any"
	var x any
	x = v // want "secret.Value passed as any"
	var y fmt.Stringer = nil
	_ = []any{v} // want "secret.Value passed as any"
	_ = map[string]any{"k": v} // want "secret.Value passed as any"
	_ = struct{ A any }{A: v} // want "secret.Value passed as any"
	ch := make(chan any, 1)
	ch <- v // want "secret.Value passed as any"
	_ = func() any { return *p } // want "secret.Value passed as any"
	_ = v.Equal(nil)
	_, _, _ = x, y, ret
	w := v
	_ = w
}
