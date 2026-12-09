package pdfutil

import (
	"bytes"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	_ "image/jpeg"
	_ "image/png"
	"math"
	"strings"

	"github.com/fogleman/gg"
	xdraw "golang.org/x/image/draw"
)

// OverlayScale is the overlay's pixels per PDF point (4 ≈ 288 dpi), so ink stays sharp when zoomed or printed.
const OverlayScale = 4.0

// inkColor is the near-black used for typed values, matching the signing screen.
var inkColor = color.RGBA{R: 17, G: 24, B: 39, A: 255}

// fieldPadding keeps values off the edges of their box, in points.
const fieldPadding = 1.5

func fieldRect(pageW, pageH, xPct, yPct, wPct, hPct float64) (x, y, w, h float64) {
	return pageW * xPct / 100, pageH * yPct / 100, pageW * wPct / 100, pageH * hPct / 100
}

// fitImageSize scales an image to fit inside the box, keeping its aspect ratio.
// Small images are scaled up too, so a signature fills its field instead of appearing tiny.
func fitImageSize(imgW, imgH, boxW, boxH float64) (float64, float64) {
	if imgW <= 0 || imgH <= 0 || boxW <= 0 || boxH <= 0 {
		return boxW, boxH
	}
	scale := math.Min(boxW/imgW, boxH/imgH)
	return imgW * scale, imgH * scale
}

// knockOutPaper makes white and near-white pixels transparent, so a signature photographed
// or drawn on white paper doesn't paint a white rectangle over the document's lines.
// Images that already carry transparency are left alone.
func knockOutPaper(src image.Image) image.Image {
	bounds := src.Bounds()
	rgba := image.NewNRGBA(bounds)
	draw.Draw(rgba, bounds, src, bounds.Min, draw.Src)
	for i := 3; i < len(rgba.Pix); i += 4 {
		if rgba.Pix[i] < 250 {
			return rgba
		}
	}
	for i := 0; i < len(rgba.Pix); i += 4 {
		r, g, b := float64(rgba.Pix[i]), float64(rgba.Pix[i+1]), float64(rgba.Pix[i+2])
		lum := 0.299*r + 0.587*g + 0.114*b
		switch {
		case lum >= 235:
			rgba.Pix[i+3] = 0
		case lum > 200:
			// Feather the edge between ink and paper so strokes don't get a hard halo.
			rgba.Pix[i+3] = uint8(255 * (235 - lum) / 35)
		}
	}
	return rgba
}

// drawStampImage draws a signature image left-aligned and vertically centred in its box.
// The image is resampled once, straight to its final pixel size, with a high-quality filter:
// letting gg shrink a large signature through a transform uses bilinear sampling, which
// skips pixels and leaves strokes jagged and broken.
func drawStampImage(dc *gg.Context, img image.Image, boxX, boxY, boxW, boxH float64) {
	boxX += fieldPadding / 2
	boxY += fieldPadding / 2
	boxW = math.Max(1, boxW-fieldPadding)
	boxH = math.Max(1, boxH-fieldPadding)

	img = knockOutPaper(img)
	bounds := img.Bounds()
	drawW, drawH := fitImageSize(float64(bounds.Dx()), float64(bounds.Dy()), boxW, boxH)
	pxW := int(math.Max(1, math.Round(drawW*OverlayScale)))
	pxH := int(math.Max(1, math.Round(drawH*OverlayScale)))

	scaled := image.NewNRGBA(image.Rect(0, 0, pxW, pxH))
	xdraw.CatmullRom.Scale(scaled, scaled.Bounds(), img, bounds, xdraw.Over, nil)

	x := boxX
	y := boxY + (boxH-drawH)/2
	dc.Push()
	dc.Translate(x, y)
	dc.Scale(1/OverlayScale, 1/OverlayScale)
	dc.DrawImage(scaled, 0, 0)
	dc.Pop()
}

// drawStampCheck draws a check mark centred in a checkbox field.
func drawStampCheck(dc *gg.Context, boxX, boxY, boxW, boxH float64) {
	size := math.Min(boxW, boxH) * 0.8
	cx := boxX + boxW/2
	cy := boxY + boxH/2
	left := cx - size/2
	top := cy - size/2
	dc.Push()
	dc.SetColor(inkColor)
	dc.SetLineWidth(math.Max(1.1, size*0.2))
	dc.SetLineCapRound()
	dc.SetLineJoinRound()
	dc.MoveTo(left+size*0.12, top+size*0.55)
	dc.LineTo(left+size*0.4, top+size*0.82)
	dc.LineTo(left+size*0.9, top+size*0.18)
	dc.Stroke()
	dc.Pop()
}

// drawStampText writes a value left-aligned and vertically centred, sized to sit on the
// field's line like handwriting would: as large as the box allows, never larger than 12pt.
func drawStampText(dc *gg.Context, text string, boxX, boxY, boxW, boxH float64) error {
	text = strings.TrimSpace(text)
	if text == "" {
		return nil
	}
	availW := math.Max(1, boxW-2*fieldPadding)
	minSize := 5.0
	size := math.Max(minSize, math.Min(12, boxH*0.68))
	for {
		if err := dc.LoadFontFace(fontRegularPath, size); err != nil {
			return err
		}
		w, _ := dc.MeasureString(text)
		if w <= availW || size <= minSize {
			break
		}
		size = math.Max(minSize, size-0.25)
	}
	dc.SetColor(inkColor)
	// Sit the baseline just above the bottom of the box (the form line), like handwriting,
	// instead of floating in the middle; leave room for descenders.
	baseline := boxY + boxH - math.Max(1, math.Min(boxH*0.22, size*0.25))
	dc.DrawStringAnchored(text, boxX+fieldPadding, baseline, 0, 0)
	return nil
}

// renderStampPNG draws one field's appearance (signature image, check mark, or text that the
// standard PDF font can't encode) into a transparent PNG covering just that field's box, at
// OverlayScale pixels per point. Ordinary text is written as real PDF text instead (see vector.go).
func renderStampPNG(stamp Stamp, boxW, boxH float64) ([]byte, error) {
	width := int(math.Max(1, math.Ceil(boxW*OverlayScale)))
	height := int(math.Max(1, math.Ceil(boxH*OverlayScale)))
	if boxW <= 0 || boxH <= 0 {
		return nil, fmt.Errorf("invalid field dimensions")
	}

	dc := gg.NewContext(width, height)
	dc.Scale(OverlayScale, OverlayScale)
	dc.SetColor(color.Transparent)
	dc.Clear()

	switch {
	case stamp.Checked:
		drawStampCheck(dc, 0, 0, boxW, boxH)
	case len(stamp.Image) > 0:
		img, _, err := image.Decode(bytes.NewReader(stamp.Image))
		if err != nil {
			return nil, fmt.Errorf("decode stamp image: %w", err)
		}
		drawStampImage(dc, img, 0, 0, boxW, boxH)
	default:
		if err := drawStampText(dc, stamp.Text, 0, 0, boxW, boxH); err != nil {
			return nil, err
		}
	}

	var buf bytes.Buffer
	if err := dc.EncodePNG(&buf); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
