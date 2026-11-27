package a

import (
	"log"
	"os"
)

func F() {
	panic("x") // want "panic outside main"
	os.Exit(1) // want "os.Exit outside main"
	log.Fatalf("x") // want "log.Fatalf outside main"
	log.Panic("x") // want "log.Panic outside main"
	log.Printf("x")
}

func G(panic func(string)) { panic("shadowed") }

var exit = os.Exit // want "os.Exit outside main"
