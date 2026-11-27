package setup

import "os"

func F() { _, _ = os.ReadFile("/etc/loft/identity.json") }
