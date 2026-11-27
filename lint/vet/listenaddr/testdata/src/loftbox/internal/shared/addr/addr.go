package addr

import "net"

func Listen() (net.Listener, error) {
	_ = ":9" // want "wildcard listen address"
	return net.Listen("tcp", "127.0.0.1:0")
}
