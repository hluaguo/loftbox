package a

import (
	_ "net/http"

	_ "loftbox/gateway/gw"
	_ "loftbox/internal/shared/s"
	_ "loftbox/internal/other/o" // want "gateway/ imports only itself and internal/shared"
	_ "loftbox/internal/host/h" // want "gateway/ imports only itself and internal/shared"
)
