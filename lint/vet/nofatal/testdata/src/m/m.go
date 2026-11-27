package main

import "os"

func main() {
	defer os.Exit(1)
	panic("ok in main")
}
