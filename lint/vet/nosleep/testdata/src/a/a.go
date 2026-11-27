package a

import "time"

func F() {
	time.Sleep(time.Second) // want "time.Sleep"
	_ = time.NewTicker(time.Second)
}

var pause = time.Sleep // want "time.Sleep"
