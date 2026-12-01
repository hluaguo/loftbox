package loftd

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"errors"
	"fmt"
	"html/template"
	"io"
	"path"
	"strconv"
	"strings"
)

const (
	maxOfficeEntries  = 4096
	maxOfficeXML      = 16 << 20
	maxOfficeXMLTotal = 32 << 20
	maxOfficeText     = 200_000
	maxSheetRows      = 50
	maxSheetCols      = 12
	maxOfficeSheets   = 8
	maxOfficeSlides   = 30
)

var errOfficeLimit = errors.New("office preview exceeds the reading limit")

type officeArchive struct {
	parts map[string]*zip.File
	read  int64
}

func openOfficeArchive(reader io.ReaderAt, size int64) (*officeArchive, error) {
	z, err := zip.NewReader(reader, size)
	if err != nil {
		return nil, fmt.Errorf("open Office package: %w", err)
	}
	if len(z.File) > maxOfficeEntries {
		return nil, errOfficeLimit
	}
	a := &officeArchive{parts: map[string]*zip.File{}}
	for _, part := range z.File {
		if _, duplicate := a.parts[part.Name]; duplicate {
			return nil, errors.New("duplicate Office part")
		}
		a.parts[part.Name] = part
	}
	return a, nil
}

func (a *officeArchive) tokens(name string, visit func(xml.Token) error) error {
	part := a.parts[name]
	if part == nil {
		return fmt.Errorf("office package is missing %s", name)
	}
	if part.UncompressedSize64 > maxOfficeXML || a.read+int64(part.UncompressedSize64) > maxOfficeXMLTotal {
		return errOfficeLimit
	}
	file, err := part.Open()
	if err != nil {
		return fmt.Errorf("open Office part: %w", err)
	}
	defer file.Close()
	limit := min(int64(maxOfficeXML), maxOfficeXMLTotal-a.read)
	data, err := io.ReadAll(io.LimitReader(file, limit+1))
	if err != nil {
		return fmt.Errorf("read Office part: %w", err)
	}
	a.read += int64(len(data))
	if int64(len(data)) > limit {
		return errOfficeLimit
	}
	decoder := xml.NewDecoder(bytes.NewReader(data))
	for {
		token, err := decoder.Token()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("read Office XML: %w", err)
		}
		if _, directive := token.(xml.Directive); directive {
			return errors.New("unsupported Office XML declaration")
		}
		if err := visit(token); err != nil {
			return err
		}
	}
}

func xmlAttr(tag xml.StartElement, name string) string {
	for _, attr := range tag.Attr {
		if attr.Name.Local == name {
			return attr.Value
		}
	}
	return ""
}

func relationID(tag xml.StartElement) string {
	for _, attr := range tag.Attr {
		if attr.Name.Local == "id" && strings.HasSuffix(attr.Name.Space, "/relationships") {
			return attr.Value
		}
	}
	return ""
}

func (a *officeArchive) relations(file, root, prefix string) (map[string]string, error) {
	relations := map[string]string{}
	err := a.tokens(file, func(token xml.Token) error {
		tag, ok := token.(xml.StartElement)
		if !ok || tag.Name.Local != "Relationship" || xmlAttr(tag, "TargetMode") == "External" {
			return nil
		}
		target := xmlAttr(tag, "Target")
		name := path.Join(root, target)
		if strings.HasPrefix(target, "/") {
			name = path.Clean(strings.TrimPrefix(target, "/"))
		}
		if strings.HasPrefix(name, prefix) && !strings.Contains(strings.TrimPrefix(name, prefix), "/") && path.Ext(name) == ".xml" {
			relations[xmlAttr(tag, "Id")] = name
		}
		return nil
	})
	return relations, err
}

type officeSection struct {
	Title      string
	Paragraphs []string
	Columns    []string
	Rows       [][]string
	Partial    bool
}

type officeView struct {
	Title    string
	Sections []officeSection
	Partial  bool
}

func (a *officeArchive) paragraphs(part string, remaining *int) (officeSection, error) {
	var result officeSection
	var line strings.Builder
	capture := false
	err := a.tokens(part, func(token xml.Token) error {
		switch tag := token.(type) {
		case xml.StartElement:
			switch tag.Name.Local {
			case "p":
				line.Reset()
			case "t":
				capture = true
			case "tab":
				line.WriteByte('\t')
			case "br":
				line.WriteByte('\n')
			}
		case xml.CharData:
			if capture && line.Len() < *remaining {
				line.Write(tag[:min(len(tag), *remaining-line.Len())])
			}
		case xml.EndElement:
			switch tag.Name.Local {
			case "t":
				capture = false
			case "p":
				if value := strings.TrimSpace(line.String()); value != "" {
					if len(result.Paragraphs) < 3000 && *remaining > 0 {
						result.Paragraphs = append(result.Paragraphs, value[:min(len(value), *remaining)])
						*remaining -= min(len(value), *remaining)
					} else {
						result.Partial = true
					}
				}
			}
		}
		return nil
	})
	if *remaining == 0 {
		result.Partial = true
	}
	return result, err
}

func (a *officeArchive) presentation() (officeView, error) {
	relationships, err := a.relations("ppt/_rels/presentation.xml.rels", "ppt", "ppt/slides/")
	if err != nil {
		return officeView{}, err
	}
	var ids []string
	err = a.tokens("ppt/presentation.xml", func(token xml.Token) error {
		if tag, ok := token.(xml.StartElement); ok && tag.Name.Local == "sldId" {
			ids = append(ids, relationID(tag))
		}
		return nil
	})
	if err != nil {
		return officeView{}, err
	}
	if len(ids) == 0 {
		return officeView{}, errors.New("presentation has no slides")
	}
	result := officeView{Title: "PowerPoint presentation", Partial: len(ids) > maxOfficeSlides}
	remaining := maxOfficeText
	for i, id := range ids[:min(len(ids), maxOfficeSlides)] {
		section, err := a.paragraphs(relationships[id], &remaining)
		if err != nil {
			return officeView{}, err
		}
		section.Title = fmt.Sprintf("Slide %d", i+1)
		result.Sections = append(result.Sections, section)
		if remaining == 0 {
			result.Partial = true
			break
		}
	}
	return result, nil
}

func (a *officeArchive) sharedStrings() ([]string, error) {
	if a.parts["xl/sharedStrings.xml"] == nil {
		return nil, nil
	}
	var result []string
	var value strings.Builder
	capture := false
	err := a.tokens("xl/sharedStrings.xml", func(token xml.Token) error {
		switch tag := token.(type) {
		case xml.StartElement:
			if tag.Name.Local == "si" {
				value.Reset()
			}
			if tag.Name.Local == "t" {
				capture = true
			}
		case xml.CharData:
			if capture && value.Len() < 512 {
				value.Write(tag[:min(len(tag), 512-value.Len())])
			}
		case xml.EndElement:
			if tag.Name.Local == "t" {
				capture = false
			}
			if tag.Name.Local == "si" {
				if len(result) >= 200_000 {
					return errOfficeLimit
				}
				result = append(result, value.String())
			}
		}
		return nil
	})
	return result, err
}

func officeColumn(address string) int {
	column := 0
	for _, c := range address {
		if c < 'A' || c > 'Z' {
			break
		}
		column = column*26 + int(c-'A'+1)
		if column > maxSheetCols {
			return maxSheetCols + 1
		}
	}
	return column
}

func sheetValue(kind, value string, stringsTable []string) string {
	switch kind {
	case "s":
		index, err := strconv.Atoi(value)
		if err == nil && index >= 0 && index < len(stringsTable) {
			return stringsTable[index]
		}
		return ""
	case "b":
		if value == "1" {
			return "TRUE"
		}
		return "FALSE"
	default:
		return value
	}
}

func (a *officeArchive) grid(part string, stringsTable []string) (officeSection, error) {
	var result officeSection
	var row []string
	var value strings.Builder
	var kind, capture string
	column, width, rowNumber := 0, 0, 0
	err := a.tokens(part, func(token xml.Token) error {
		switch tag := token.(type) {
		case xml.StartElement:
			switch tag.Name.Local {
			case "row":
				rowNumber++
				if len(result.Rows) >= maxSheetRows {
					result.Partial = true
					row = nil
				} else {
					row = make([]string, maxSheetCols+1)
					row[0] = xmlAttr(tag, "r")
					if row[0] == "" {
						row[0] = strconv.Itoa(rowNumber)
					}
				}
			case "c":
				column = officeColumn(xmlAttr(tag, "r"))
				kind = xmlAttr(tag, "t")
				value.Reset()
				if column > maxSheetCols {
					result.Partial = true
				}
			case "v", "t":
				capture = tag.Name.Local
			}
		case xml.CharData:
			if row != nil && column > 0 && column <= maxSheetCols && capture != "" && value.Len() < 512 {
				value.Write(tag[:min(len(tag), 512-value.Len())])
			}
		case xml.EndElement:
			if tag.Name.Local == capture {
				capture = ""
			}
			switch tag.Name.Local {
			case "c":
				if row != nil && column > 0 && column <= maxSheetCols {
					row[column] = sheetValue(kind, value.String(), stringsTable)
					width = max(width, column)
				}
				column = 0
			case "row":
				if row != nil {
					result.Rows = append(result.Rows, row)
				}
				row = nil
			}
		}
		return nil
	})
	result.Columns = []string{"Row"}
	for i := range width {
		result.Columns = append(result.Columns, string(rune('A'+i)))
	}
	for i := range result.Rows {
		result.Rows[i] = result.Rows[i][:width+1]
	}
	return result, err
}

func (a *officeArchive) workbook() (officeView, error) {
	relationships, err := a.relations("xl/_rels/workbook.xml.rels", "xl", "xl/worksheets/")
	if err != nil {
		return officeView{}, err
	}
	stringsTable, err := a.sharedStrings()
	if err != nil {
		return officeView{}, err
	}
	type sheetRef struct{ title, part string }
	var sheets []sheetRef
	err = a.tokens("xl/workbook.xml", func(token xml.Token) error {
		if tag, ok := token.(xml.StartElement); ok && tag.Name.Local == "sheet" {
			if part := relationships[relationID(tag)]; part != "" {
				sheets = append(sheets, sheetRef{xmlAttr(tag, "name"), part})
			}
		}
		return nil
	})
	if err != nil {
		return officeView{}, err
	}
	if len(sheets) == 0 {
		return officeView{}, errors.New("workbook has no readable sheets")
	}
	result := officeView{Title: "Excel workbook", Partial: len(sheets) > maxOfficeSheets}
	for _, sheet := range sheets[:min(len(sheets), maxOfficeSheets)] {
		section, err := a.grid(sheet.part, stringsTable)
		if err != nil {
			return officeView{}, err
		}
		section.Title = sheet.title
		result.Sections = append(result.Sections, section)
	}
	return result, nil
}

const officePreviewTemplate = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{.Title}}</title><style>
:root{color-scheme:light dark}body{margin:0;padding:24px;font:14px/1.65 system-ui,sans-serif;color:CanvasText;background:Canvas}
header{margin-bottom:24px}h1{font-size:16px;margin:0;font-weight:650}h2{font-size:14px;margin:0 0 12px;font-weight:650}
.note{color:GrayText;font-size:12px}section{margin:0 0 24px}p{margin:8px 0;white-space:pre-wrap;overflow-wrap:anywhere}
.grid{overflow:auto}table{border-collapse:collapse;font-size:13px;width:max-content;min-width:100%}th,td{border:1px solid GrayText;padding:6px 10px;text-align:left;vertical-align:top;max-width:240px;overflow-wrap:anywhere}th{font-weight:600}td:first-child{color:GrayText}
</style></head><body><header><h1>{{.Title}}</h1></header>
{{range .Sections}}<section>{{if .Title}}<h2>{{.Title}}</h2>{{end}}
{{range .Paragraphs}}<p>{{.}}</p>{{end}}
{{if .Columns}}<div class="grid"><table><thead><tr>{{range .Columns}}<th scope="col">{{.}}</th>{{end}}</tr></thead><tbody>{{range .Rows}}<tr>{{range .}}<td>{{.}}</td>{{end}}</tr>{{end}}</tbody></table></div>{{end}}
{{if .Partial}}<p class="note">Only part of this content is shown.</p>{{end}}</section>{{end}}
{{if .Partial}}<p class="note">More content is available in the original file.</p>{{end}}</body></html>`

func officePreview(reader io.ReaderAt, size int64, extension string) ([]byte, error) {
	a, err := openOfficeArchive(reader, size)
	if err != nil {
		return nil, err
	}
	var view officeView
	switch extension {
	case ".docx":
		remaining := maxOfficeText
		var section officeSection
		section, err = a.paragraphs("word/document.xml", &remaining)
		view = officeView{Title: "Word document", Sections: []officeSection{section}}
	case ".xlsx":
		view, err = a.workbook()
	case ".pptx":
		view, err = a.presentation()
	}
	if err != nil {
		return nil, err
	}
	tmpl, err := template.New("office").Parse(officePreviewTemplate)
	if err != nil {
		return nil, fmt.Errorf("parse Office preview template: %w", err)
	}
	var result bytes.Buffer
	if err := tmpl.Execute(&result, view); err != nil {
		return nil, fmt.Errorf("render Office preview: %w", err)
	}
	if result.Len() > maxPagePreview {
		return nil, errOfficeLimit
	}
	return result.Bytes(), nil
}
