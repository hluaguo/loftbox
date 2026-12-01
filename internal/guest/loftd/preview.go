package loftd

import (
	"bytes"
	"errors"
	"io"
	"mime"
	"net/http"
	"path"
	"strings"

	"loftbox/internal/shared/httpx"
)

const (
	maxPagePreview   = 4 << 20
	maxMediaPreview  = 32 << 20
	previewCSP       = "default-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'"
	pagePreviewCSP   = "sandbox allow-scripts; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; " + previewCSP
	vectorPreviewCSP = "sandbox; style-src 'unsafe-inline'; img-src data:; " + previewCSP
)

type previewFormat struct {
	mime string
	csp  string
	max  int64
}

var previewFormats = map[string]previewFormat{
	".html": {"text/html; charset=utf-8", pagePreviewCSP, maxPagePreview},
	".htm":  {"text/html; charset=utf-8", pagePreviewCSP, maxPagePreview},
	".svg":  {"image/svg+xml", vectorPreviewCSP, maxPagePreview},
	".png":  {"image/png", previewCSP, maxMediaPreview},
	".jpg":  {"image/jpeg", previewCSP, maxMediaPreview},
	".jpeg": {"image/jpeg", previewCSP, maxMediaPreview},
	".gif":  {"image/gif", previewCSP, maxMediaPreview},
	".webp": {"image/webp", previewCSP, maxMediaPreview},
	".pdf":  {"application/pdf", previewCSP, maxMediaPreview},
	".docx": {"text/html; charset=utf-8", vectorPreviewCSP, maxMediaPreview},
	".xlsx": {"text/html; charset=utf-8", vectorPreviewCSP, maxMediaPreview},
	".pptx": {"text/html; charset=utf-8", vectorPreviewCSP, maxMediaPreview},
}

func (s *Server) previewFile(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("path")
	extension := strings.ToLower(path.Ext(name))
	format, ok := previewFormats[extension]
	if !ok {
		httpx.Error(w, http.StatusUnsupportedMediaType, "this type of file cannot be previewed")
		return
	}
	info, err := s.cfg.Workspace.Stat(name)
	if err != nil {
		s.fileError(w, err)
		return
	}
	if !info.Mode().IsRegular() {
		httpx.Error(w, http.StatusBadRequest, "not a regular file")
		return
	}
	f, err := s.cfg.Workspace.Open(name)
	if err != nil {
		s.fileError(w, err)
		return
	}
	defer f.Close()
	info, err = f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		httpx.Error(w, http.StatusBadRequest, "not a regular file")
		return
	}
	if info.Size() > format.max {
		httpx.Error(w, http.StatusRequestEntityTooLarge, "that file is too large to preview")
		return
	}
	var reader io.ReadSeeker = io.NewSectionReader(f, 0, info.Size())
	if extension == ".docx" || extension == ".xlsx" || extension == ".pptx" {
		preview, err := officePreview(f, info.Size(), extension)
		if err != nil {
			if errors.Is(err, errOfficeLimit) {
				httpx.Error(w, http.StatusRequestEntityTooLarge, "that Office file is too large to preview")
			} else {
				httpx.Error(w, http.StatusUnprocessableEntity, "that Office file could not be read")
			}
			return
		}
		reader = bytes.NewReader(preview)
	}
	w.Header().Set("Content-Type", format.mime)
	w.Header().Set("Content-Disposition", mime.FormatMediaType("inline", map[string]string{"filename": path.Base(name)}))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", format.csp)
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Cache-Control", "no-store")
	http.ServeContent(w, r, "", info.ModTime(), reader)
}
