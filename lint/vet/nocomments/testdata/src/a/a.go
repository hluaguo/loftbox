//go:build !never

package a // want "comments are banned"

/* block */ // want "comments are banned" "comments are banned"

//go:embed a.go
var _ string

//go:generate echo // want "comments are banned"

//nolint:all // want "comments are banned"
func F() {}
