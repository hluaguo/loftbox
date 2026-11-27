package main

import (
	_ "loftbox/gateway/gw"
	_ "loftbox/internal/guest/g" // want "loftbox is the host binary"
)

func main() {}
