package main

import (
	_ "loftbox/internal/guest/g"
	_ "loftbox/internal/host/h" // want "loftd is the guest binary"
)

func main() {}
