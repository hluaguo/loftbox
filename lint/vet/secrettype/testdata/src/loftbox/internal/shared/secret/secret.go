package secret

import "fmt"

type Value struct{ b []byte }

func (v Value) Equal(b []byte) bool { return string(v.b) == string(b) }

func Leak(v Value) { fmt.Println(v) }
