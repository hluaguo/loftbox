package a

import "net/http"

func F() {
	_ = http.DefaultClient // want "http.DefaultClient: use internal/shared/httpx"
	_ = http.DefaultTransport // want "http.DefaultTransport: use internal/shared/httpx"
	_, _ = http.Get("http://x") // want "http.Get uses the default client"
	_ = &http.Client{} // want "http.Client literal"
	_ = http.Server{} // want "http.Server literal"
	_ = new(http.Transport) // want "http.Transport literal"
	_ = http.Header{}
	_, _ = http.NewRequest("GET", "http://x", nil)
}
