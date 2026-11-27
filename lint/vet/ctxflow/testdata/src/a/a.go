package a

import "context"

func F() context.Context {
	_ = context.TODO() // want "context.TODO"
	return context.Background() // want "context.Background"
}
