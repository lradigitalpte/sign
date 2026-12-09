package pdfutil

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"strconv"
	"strings"

	"github.com/pdfcpu/pdfcpu/pkg/api"
	"github.com/pdfcpu/pdfcpu/pkg/pdfcpu/model"
	"github.com/pdfcpu/pdfcpu/pkg/pdfcpu/types"
)

type Stamp struct {
	Page   int
	X      float64
	Y      float64
	Width  float64
	Height float64
	Text   string
	Image  []byte
	// Checked draws a check mark (checkbox fields) instead of Text or Image.
	Checked bool
}

func CountPages(data []byte) (int, error) {
	if len(data) == 0 {
		return 0, fmt.Errorf("empty PDF")
	}
	count, err := api.PageCount(bytes.NewReader(data), nil)
	if err != nil {
		return 0, err
	}
	if count < 1 {
		return 0, fmt.Errorf("PDF has no pages")
	}
	return count, nil
}

func Sample(pages int) ([]byte, error) {
	if pages < 1 {
		pages = 1
	}
	content := map[string]any{}
	for i := 1; i <= pages; i++ {
		content[strconv.Itoa(i)] = map[string]any{
			"content": map[string]any{
				"text": []any{
					map[string]any{
						"value":  fmt.Sprintf("Page %d", i),
						"anchor": "c",
						"font":   map[string]any{"name": "Helvetica", "size": 18},
					},
				},
			},
		}
	}
	raw, err := json.Marshal(map[string]any{"paper": "A4", "pages": content})
	if err != nil {
		return nil, err
	}
	var out bytes.Buffer
	if err := api.Create(nil, bytes.NewReader(raw), &out, nil); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

// StampFields draws filled-in field values onto the document. Text values become real PDF
// text (sharp at any zoom, selectable and searchable); signatures, initials, check marks and
// text the standard font can't show become small images sized to their own field.
func StampFields(data []byte, stamps []Stamp) ([]byte, error) {
	if len(stamps) == 0 {
		return data, nil
	}
	dims, err := api.PageDims(bytes.NewReader(data), nil)
	if err != nil {
		return nil, err
	}
	images := map[int][]*model.Watermark{}
	texts := map[int][]vectorText{}
	textStamps := map[int][]Stamp{} // kept for the image fallback below
	for pageNumber, dim := range dims {
		page := pageNumber + 1
		for _, stamp := range stamps {
			if stamp.Page != page {
				continue
			}
			boxX, boxY, boxW, boxH := fieldRect(dim.Width, dim.Height, stamp.X, stamp.Y, stamp.Width, stamp.Height)
			if boxW <= 0 || boxH <= 0 {
				continue
			}
			if !stamp.Checked && len(stamp.Image) == 0 {
				text := strings.TrimSpace(stamp.Text)
				if text == "" {
					continue
				}
				if coreFontEncodable(text) {
					texts[page] = append(texts[page], layoutVectorText(text, dim.Height, boxX, boxY, boxW, boxH))
					textStamps[page] = append(textStamps[page], stamp)
					continue
				}
			}
			watermark, err := stampWatermark(stamp, dim.Height, boxX, boxY, boxW, boxH)
			if err != nil {
				return nil, fmt.Errorf("stamp field on page %d: %w", page, err)
			}
			images[page] = append(images[page], watermark)
		}
	}

	out := data
	if len(texts) > 0 {
		stamped, err := addVectorText(out, texts)
		if err == nil {
			out = stamped
		} else {
			// Some PDFs pdfcpu can stamp images onto but not rewrite as text: draw the text as images.
			for page, items := range textStamps {
				dim := dims[page-1]
				for _, stamp := range items {
					boxX, boxY, boxW, boxH := fieldRect(dim.Width, dim.Height, stamp.X, stamp.Y, stamp.Width, stamp.Height)
					watermark, werr := stampWatermark(stamp, dim.Height, boxX, boxY, boxW, boxH)
					if werr != nil {
						return nil, fmt.Errorf("stamp field on page %d: %w", page, werr)
					}
					images[page] = append(images[page], watermark)
				}
			}
		}
	}
	if len(images) > 0 {
		var buf bytes.Buffer
		if err := api.AddWatermarksSliceMap(bytes.NewReader(out), &buf, images, nil); err != nil {
			return nil, err
		}
		out = buf.Bytes()
	}
	return out, nil
}

// stampWatermark renders one field to a small PNG and anchors it at the field's box.
// boxY is measured from the page top; pdfcpu offsets are from the bottom-left corner.
func stampWatermark(stamp Stamp, pageH, boxX, boxY, boxW, boxH float64) (*model.Watermark, error) {
	png, err := renderStampPNG(stamp, boxW, boxH)
	if err != nil {
		return nil, err
	}
	pixelWidth := math.Max(1, math.Ceil(boxW*OverlayScale))
	desc := fmt.Sprintf("pos:bl, off:%.3f %.3f, rot:0, scale:%.6f abs, op:1", boxX, pageH-(boxY+boxH), boxW/pixelWidth)
	return api.ImageWatermarkForReader(bytes.NewReader(png), desc, true, false, types.POINTS)
}

func Evidence(title string, lines []string) ([]byte, error) {
	title = strings.TrimSpace(title)
	if title == "" {
		title = "Evidence certificate"
	}
	const perPage = 36
	if len(lines) == 0 {
		lines = []string{"No events recorded."}
	}
	pages := map[string]any{}
	page := 1
	for start := 0; start < len(lines); start += perPage {
		end := start + perPage
		if end > len(lines) {
			end = len(lines)
		}
		heading := title
		if page > 1 {
			heading = fmt.Sprintf("%s (page %d)", title, page)
		}
		pages[strconv.Itoa(page)] = map[string]any{
			"content": map[string]any{
				"text": []any{
					map[string]any{
						"value":  heading,
						"anchor": "tl",
						"dx":     36,
						"dy":     36,
						"font":   map[string]any{"name": "Helvetica-Bold", "size": 14},
					},
					map[string]any{
						"value":  strings.Join(lines[start:end], "\n"),
						"anchor": "tl",
						"dx":     36,
						"dy":     64,
						"font":   map[string]any{"name": "Courier", "size": 8},
					},
				},
			},
		}
		page++
	}
	raw, err := json.Marshal(map[string]any{"paper": "A4", "pages": pages})
	if err != nil {
		return nil, err
	}
	var out bytes.Buffer
	if err := api.Create(nil, bytes.NewReader(raw), &out, nil); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}
