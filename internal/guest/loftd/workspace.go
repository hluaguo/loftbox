package loftd

import (
	"embed"
	"io/fs"
)

//go:embed workspace
var workspaceFS embed.FS

func WorkspaceUI() fs.FS {
	sub, _ := fs.Sub(workspaceFS, "workspace")
	return sub
}
