package a

import (
	_ "loftbox/internal/shared/s"
	_ "loftbox/internal/host/h" // want "internal/shared imports only itself"
)
