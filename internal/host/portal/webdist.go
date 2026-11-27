package portal

import (
	"embed"
	"io/fs"
)

//go:embed webdist
var webFiles embed.FS

func Web() fs.FS {
	sub, err := fs.Sub(webFiles, "webdist")
	if err != nil {
		return webFiles
	}
	return sub
}
