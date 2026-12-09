package pdfutil

import (
	"bytes"
	"encoding/json"
	"math"
	"strconv"

	"github.com/pdfcpu/pdfcpu/pkg/api"
	"github.com/pdfcpu/pdfcpu/pkg/font"
)

// stampFont is a standard PDF font: every viewer has it, so nothing needs embedding, and it
// covers Latin-1 (English and most Western European names and addresses).
const stampFont = "Helvetica"

const (
	maxTextSize = 12
	minTextSize = 5
)

// vectorText is one field value written as real, selectable PDF text.
type vectorText struct {
	Value string
	X, Y  float64 // lower-left page coordinates passed to pdfcpu (bottom of the glyph box)
	Size  int
}

// coreFontEncodable reports whether the standard font can show every character of text.
// Anything else (e.g. Arabic, CJK, emoji) is drawn as a small image instead.
func coreFontEncodable(text string) bool {
	for _, r := range text {
		if (r < 0x20 || r > 0x7E) && (r < 0xA0 || r > 0xFF) {
			return false
		}
	}
	return true
}

// coreTextWidth is the width of text in points at size, measured per character (pdfcpu's own
// helper measures UTF-8 bytes, which overcounts accented letters).
func coreTextWidth(text string, size int) float64 {
	units := 0
	for _, r := range text {
		units += font.CharWidth(stampFont, r)
	}
	return float64(units) * float64(size) / 1000
}

// layoutVectorText places text the same way the raster path did: left-aligned with padding,
// as large as the box allows up to 12pt (shrinking to fit the width), and with the baseline
// just above the bottom of the box, on the form line. boxY is measured from the page top.
func layoutVectorText(text string, pageH, boxX, boxY, boxW, boxH float64) vectorText {
	availW := math.Max(1, boxW-2*fieldPadding)
	size := int(math.Floor(math.Max(minTextSize, math.Min(maxTextSize, boxH*0.68))))
	for size > minTextSize && coreTextWidth(text, size) > availW {
		size--
	}
	baselineFromTop := boxY + boxH - math.Max(1, math.Min(boxH*0.22, float64(size)*0.25))
	// pdfcpu puts the baseline at pos.y + ceil(descent), so subtract that to land it exactly.
	posY := (pageH - baselineFromTop) - math.Ceil(font.Descent(stampFont, size))
	return vectorText{Value: text, X: boxX + fieldPadding, Y: posY, Size: size}
}

// addVectorText writes the texts onto their pages as real PDF text in one pass.
func addVectorText(data []byte, texts map[int][]vectorText) ([]byte, error) {
	pages := map[string]any{}
	for page, items := range texts {
		entries := make([]any, 0, len(items))
		for _, item := range items {
			entries = append(entries, map[string]any{
				"value": item.Value,
				"pos":   [2]float64{round2(item.X), round2(item.Y)},
				"font":  map[string]any{"name": stampFont, "size": item.Size, "col": "#111827"},
			})
		}
		pages[strconv.Itoa(page)] = map[string]any{"content": map[string]any{"text": entries}}
	}
	raw, err := json.Marshal(map[string]any{"origin": "LowerLeft", "pages": pages})
	if err != nil {
		return nil, err
	}
	var out bytes.Buffer
	if err := api.Create(bytes.NewReader(data), bytes.NewReader(raw), &out, nil); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

func round2(value float64) float64 {
	return math.Round(value*100) / 100
}
