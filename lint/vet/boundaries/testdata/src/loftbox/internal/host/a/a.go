package a

import (
	_ "loftbox/internal/guest/g" // want "host code never links guest code"
	_ "loftbox/internal/shared/s"
	_ "loftbox/gateway/gw"
)
