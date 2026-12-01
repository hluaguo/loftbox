package loftd_test

import (
	"archive/zip"
	"bytes"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"loftbox/internal/guest/loftd"
	"loftbox/internal/shared/clock"
	"loftbox/internal/shared/confined"
	"loftbox/internal/shared/httpx"
	"loftbox/internal/shared/secret"
)

func TestInlinePreviewsKeepDownloadsSeparate(t *testing.T) {
	e := newEnv(t)
	files := []struct {
		name, content, mime, sandbox string
	}{
		{"report.html", "<h1>Quarterly report</h1>", "text/html; charset=utf-8", "sandbox allow-scripts"},
		{"report.pdf", "%PDF-1.7\n", "application/pdf", ""},
		{"diagram.svg", `<svg xmlns="http://www.w3.org/2000/svg"/>`, "image/svg+xml", "sandbox;"},
		{"photo.png", "photo", "image/png", ""},
	}
	for _, file := range files {
		name := "/files/" + file.name
		if resp, body := e.req(t, http.MethodPut, name, file.content, true); resp.StatusCode != http.StatusCreated {
			t.Fatalf("put %s: %d %s", name, resp.StatusCode, body)
		}
		download, body := e.req(t, http.MethodGet, name, "", true)
		if download.StatusCode != http.StatusOK || body != file.content || download.Header.Get("Content-Type") != "application/octet-stream" || !strings.HasPrefix(download.Header.Get("Content-Disposition"), "attachment") || download.Header.Get("Content-Security-Policy") != "sandbox; default-src 'none'" {
			t.Fatalf("download %s: %d %q %v", name, download.StatusCode, body, download.Header)
		}
		for _, method := range []string{http.MethodHead, http.MethodGet} {
			preview, body := e.req(t, method, "/preview/"+file.name+"?revision=1", "", true)
			header := preview.Header
			if preview.StatusCode != http.StatusOK || header.Get("Content-Type") != file.mime || !strings.HasPrefix(header.Get("Content-Disposition"), "inline") || header.Get("X-Content-Type-Options") != "nosniff" || header.Get("Cache-Control") != "no-store" {
				t.Fatalf("preview %s %s: %d %v", method, name, preview.StatusCode, header)
			}
			csp := header.Get("Content-Security-Policy")
			if !strings.Contains(csp, "default-src 'none'") || !strings.Contains(csp, "form-action 'none'") || (file.sandbox != "" && !strings.Contains(csp, file.sandbox)) || strings.Contains(csp, "allow-same-origin") {
				t.Fatalf("preview %s CSP: %q", name, csp)
			}
			if (method == http.MethodGet && body != file.content) || (method == http.MethodHead && body != "") {
				t.Fatalf("preview %s %s body: %q", method, name, body)
			}
		}
	}
	resp, body := e.reqWith(t, http.MethodGet, "/preview/report.pdf", "", http.Header{"Range": {"bytes=0-3"}}, true)
	if resp.StatusCode != http.StatusPartialContent || body != "%PDF" || resp.Header.Get("Content-Type") != "application/pdf" {
		t.Fatalf("PDF range: %d %q %v", resp.StatusCode, body, resp.Header)
	}
}

func TestPreviewRefusesMissingOversizedAndUnsupportedFiles(t *testing.T) {
	e := newEnv(t)
	file := filepath.Join(e.ws, "large.html")
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Truncate(file, (4<<20)+1); err != nil {
		t.Fatal(err)
	}
	for path, code := range map[string]int{
		"/preview/large.html":  http.StatusRequestEntityTooLarge,
		"/preview/missing.pdf": http.StatusNotFound,
		"/preview/note.txt":    http.StatusUnsupportedMediaType,
	} {
		if resp, body := e.req(t, http.MethodHead, path, "", true); resp.StatusCode != code {
			t.Fatalf("%s: %d %s, want %d", path, resp.StatusCode, body, code)
		}
	}
}

func TestConditionalUploadKeepsExistingFileUntilExplicitReplace(t *testing.T) {
	e := newEnv(t)
	name := "/files/notes/report.md"
	conditional := http.Header{"If-None-Match": {"*"}}
	if resp, body := e.reqWith(t, http.MethodPut, name, "original report", conditional, true); resp.StatusCode != http.StatusCreated {
		t.Fatalf("create: %d %s", resp.StatusCode, body)
	}
	if resp, body := e.reqWith(t, http.MethodPut, name, "replacement report", conditional, true); resp.StatusCode != http.StatusPreconditionFailed {
		t.Fatalf("conditional replace: %d %s", resp.StatusCode, body)
	}
	if resp, body := e.req(t, http.MethodGet, name, "", true); resp.StatusCode != http.StatusOK || body != "original report" {
		t.Fatalf("file was changed: %d %q", resp.StatusCode, body)
	}
	if resp, body := e.req(t, http.MethodPut, name, "replacement report", true); resp.StatusCode != http.StatusCreated {
		t.Fatalf("explicit replace: %d %s", resp.StatusCode, body)
	}
	if resp, body := e.req(t, http.MethodGet, name, "", true); resp.StatusCode != http.StatusOK || body != "replacement report" {
		t.Fatalf("file was not replaced: %d %q", resp.StatusCode, body)
	}
	if entries, err := os.ReadDir(filepath.Join(e.ws, "notes")); err != nil || len(entries) != 1 {
		t.Fatalf("temporary uploads left behind: %v %v", entries, err)
	}
}

func TestDesktopWakeRequiresAnExplicitAction(t *testing.T) {
	wake := t.TempDir()
	root, err := confined.Open(wake)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	control := &loftd.Control{}
	server, err := loftd.New(loftd.Config{
		Tenant:      alice,
		Key:         secret.New([]byte("loftd-key")),
		Desktop:     &loftd.Desktop{Socket: filepath.Join(wake, "desktop.sock"), Control: control, Clock: clock.Real{}, WakeDir: root},
		WorkspaceUI: placeholderUI, Viewer: placeholderViewer, Disk: fixedDisk{}, Client: httpx.Client(2 * time.Second),
	})
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(server.Handler())
	defer srv.Close()
	e := &env{srv: srv, key: "loftd-key"}
	for _, path := range []string{"/status", "/desktop/"} {
		if resp, _ := e.req(t, http.MethodGet, path, "", true); resp.StatusCode != http.StatusOK {
			t.Fatalf("passive %s: %d", path, resp.StatusCode)
		}
	}
	if resp, _ := e.req(t, http.MethodPost, "/desktop/wake", "", false); resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unauthenticated wake: %d", resp.StatusCode)
	}
	if _, err := root.Stat("request"); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("passive requests woke desktop: %v", err)
	}
	for i := 0; i < 2; i++ {
		if resp, body := e.req(t, http.MethodPost, "/desktop/wake", "", true); resp.StatusCode != http.StatusAccepted {
			t.Fatalf("explicit wake: %d %s", resp.StatusCode, body)
		}
	}
	if _, err := root.Stat("request"); err != nil {
		t.Fatalf("no activation marker: %v", err)
	}
	if control.Held() || control.LastInput().IsZero() {
		t.Fatal("wake must count activity without taking control")
	}
}

func TestOfficePreviewsAreReadOnlyContentWithOriginalDownloads(t *testing.T) {
	e := newEnv(t)
	cases := []struct {
		name  string
		parts map[string]string
		want  []string
	}{
		{
			name:  "brief.docx",
			parts: map[string]string{"word/document.xml": `<w:document xmlns:w="urn:word"><w:body><w:p><w:r><w:t>Quarterly report &amp; &lt;script&gt;</w:t></w:r></w:p></w:body></w:document>`},
			want:  []string{"Word document", "Quarterly report &amp; &lt;script&gt;"},
		},
		{
			name: "results.xlsx",
			parts: map[string]string{
				"xl/workbook.xml":            `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sales &amp; costs" r:id="rId1"/></sheets></workbook>`,
				"xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
				"xl/sharedStrings.xml":       `<sst><si><t>Revenue</t></si></sst>`,
				"xl/worksheets/sheet1.xml":   `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Q1</t></is></c><c r="B2"><f>SUM(B3:B4)</f><v>300</v></c></row></sheetData></worksheet>`,
			},
			want: []string{"Excel workbook", "Sales &amp; costs", "<table>", "<td>Revenue</td>", "<td>300</td>"},
		},
		{
			name: "deck.pptx",
			parts: map[string]string{
				"ppt/presentation.xml":            `<p:presentation xmlns:p="urn:p" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId1"/></p:sldIdLst></p:presentation>`,
				"ppt/_rels/presentation.xml.rels": `<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/><Relationship Id="rId2" Target="slides/slide2.xml"/></Relationships>`,
				"ppt/slides/slide1.xml":           `<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><a:p><a:r><a:t>Second</a:t></a:r></a:p></p:sld>`,
				"ppt/slides/slide2.xml":           `<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><a:p><a:r><a:t>First</a:t></a:r></a:p></p:sld>`,
			},
			want: []string{"PowerPoint presentation", "<h2>Slide 1</h2>", "<p>First</p>", "<h2>Slide 2</h2>", "<p>Second</p>"},
		},
	}
	for _, c := range cases {
		raw := officePackage(t, c.parts)
		if resp, body := e.req(t, http.MethodPut, "/files/"+c.name, raw, true); resp.StatusCode != http.StatusCreated {
			t.Fatalf("put %s: %d %s", c.name, resp.StatusCode, body)
		}
		if resp, _ := e.req(t, http.MethodHead, "/preview/"+c.name, "", true); resp.StatusCode != http.StatusOK {
			t.Fatalf("head %s: %d", c.name, resp.StatusCode)
		}
		resp, body := e.req(t, http.MethodGet, "/preview/"+c.name, "", true)
		if resp.StatusCode != http.StatusOK || resp.Header.Get("Content-Type") != "text/html; charset=utf-8" || !strings.Contains(resp.Header.Get("Content-Security-Policy"), "sandbox;") || strings.Contains(resp.Header.Get("Content-Security-Policy"), "allow-scripts") {
			t.Fatalf("preview %s: %d %v %s", c.name, resp.StatusCode, resp.Header, body)
		}
		last := -1
		for _, fragment := range c.want {
			at := strings.Index(body, fragment)
			if at <= last {
				t.Fatalf("preview %s missing or reordered %q: %s", c.name, fragment, body)
			}
			last = at
		}
		download, original := e.req(t, http.MethodGet, "/files/"+c.name, "", true)
		if download.StatusCode != http.StatusOK || original != raw || !strings.HasPrefix(download.Header.Get("Content-Disposition"), "attachment") {
			t.Fatalf("download changed original %s", c.name)
		}
	}
	if resp, _ := e.req(t, http.MethodGet, "/preview/brief.docx", "", false); resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unauthenticated Office preview: %d", resp.StatusCode)
	}
}

func TestOfficePreviewRejectsInvalidAndOversizedPackages(t *testing.T) {
	e := newEnv(t)
	cases := []struct {
		name, content string
		status        int
	}{
		{"broken.docx", "not a document", http.StatusUnprocessableEntity},
		{"large.docx", officePackage(t, map[string]string{"word/document.xml": strings.Repeat("x", (16<<20)+1)}), http.StatusRequestEntityTooLarge},
		{"external.docx", officePackage(t, map[string]string{"word/document.xml": `<!DOCTYPE document SYSTEM "file:///etc/passwd"><document/>`}), http.StatusUnprocessableEntity},
	}
	for _, c := range cases {
		if resp, body := e.req(t, http.MethodPut, "/files/"+c.name, c.content, true); resp.StatusCode != http.StatusCreated {
			t.Fatalf("put: %d %s", resp.StatusCode, body)
		}
		if resp, body := e.req(t, http.MethodHead, "/preview/"+c.name, "", true); resp.StatusCode != c.status {
			t.Fatalf("preview %s: %d %q, want %d", c.name, resp.StatusCode, body, c.status)
		}
	}
}

func officePackage(t *testing.T, parts map[string]string) string {
	t.Helper()
	var buffer bytes.Buffer
	writer := zip.NewWriter(&buffer)
	for name, content := range parts {
		file, err := writer.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.WriteString(file, content); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	return buffer.String()
}
