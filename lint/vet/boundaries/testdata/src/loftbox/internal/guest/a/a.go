package a

import (
	_ "loftbox/internal/host/h" // want "carries no host or gateway code"
	_ "loftbox/gateway/gw" // want "carries no host or gateway code"
	_ "loftbox/internal/shared/s"
)
