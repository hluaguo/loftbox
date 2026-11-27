package loftd

import (
	"embed"
	"io/fs"
)

//go:embed viewer
var viewerFiles embed.FS

func Viewer() fs.FS {
	sub, err := fs.Sub(viewerFiles, "viewer")
	if err != nil {
		return viewerFiles
	}
	return sub
}
