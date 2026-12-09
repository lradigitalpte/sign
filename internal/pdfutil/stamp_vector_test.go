package pdfutil

import (
	"bytes"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"github.com/pdfcpu/pdfcpu/pkg/api"
)

// pageContent returns the decoded content streams of one page, as pdfcpu extracts them.
func pageContent(t *testing.T, data []byte, page int) string {
	t.Helper()
	dir := t.TempDir()
	if err := api.ExtractContent(bytes.NewReader(data), dir, "out", []string{strconv.Itoa(page)}, nil); err != nil {
		t.Fatal(err)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	var all strings.Builder
	for _, entry := range entries {
		raw, err := os.ReadFile(filepath.Join(dir, entry.Name()))
		if err != nil {
			t.Fatal(err)
		}
		all.Write(raw)
	}
	return all.String()
}

func baselineOf(t *testing.T, content, value string) (x, y float64) {
	t.Helper()
	// pdfcpu writes: <a b c d e f> cm BT ... <dx dy> Td <mode> Tr (value) Tj, so the baseline is (e+dx, f+dy).
	num := `([-\d.]+)`
	re := regexp.MustCompile(`[-\d.]+ [-\d.]+ [-\d.]+ [-\d.]+ ` + num + ` ` + num + ` cm BT [^()]*? ` + num + ` ` + num + ` Td \d+ Tr \(` + regexp.QuoteMeta(value) + `\) Tj`)
	match := re.FindStringSubmatch(content)
	if match == nil {
		t.Fatalf("value %q not written as PDF text; content:\n%.600s", value, content)
	}
	parse := func(text string) float64 {
		value, _ := strconv.ParseFloat(text, 64)
		return value
	}
	return parse(match[1]) + parse(match[3]), parse(match[2]) + parse(match[4])
}

func TestStampTextIsRealPDFText(t *testing.T) {
	data, err := Sample(1) // A4: 595 x 842 pt
	if err != nil {
		t.Fatal(err)
	}
	field := Stamp{Page: 1, X: 20, Y: 30, Width: 40, Height: 2.4, Text: "Dana Whitfield"}
	stamped, err := StampFields(data, []Stamp{field})
	if err != nil {
		t.Fatal(err)
	}
	content := pageContent(t, stamped, 1)
	x, y := baselineOf(t, content, "Dana Whitfield")

	pageW, pageH := 595.0, 842.0
	boxX, boxY, _, boxH := fieldRect(pageW, pageH, field.X, field.Y, field.Width, field.Height)
	size := math.Floor(math.Min(maxTextSize, boxH*0.68))
	wantX := boxX + fieldPadding
	wantBaseline := pageH - (boxY + boxH - math.Max(1, math.Min(boxH*0.22, size*0.25)))
	if math.Abs(x-wantX) > 1 || math.Abs(y-wantBaseline) > 1 {
		t.Fatalf("text at (%.2f, %.2f), want baseline at (%.2f, %.2f)", x, y, wantX, wantBaseline)
	}
	// The baseline must sit inside the field box, near its bottom (the form line).
	boxBottom := pageH - (boxY + boxH)
	if y < boxBottom || y > boxBottom+boxH/2 {
		t.Fatalf("baseline %.2f outside the lower half of the box [%.2f, %.2f]", y, boxBottom, boxBottom+boxH)
	}
}

func TestStampTextKeepsFileSmall(t *testing.T) {
	data, err := Sample(1)
	if err != nil {
		t.Fatal(err)
	}
	stamps := make([]Stamp, 0, 10)
	for i := 0; i < 10; i++ {
		stamps = append(stamps, Stamp{Page: 1, X: 15, Y: 10 + float64(i)*6, Width: 50, Height: 2.4, Text: fmt.Sprintf("Value number %d, Société Générale", i+1)})
	}
	stamped, err := StampFields(data, stamps)
	if err != nil {
		t.Fatal(err)
	}
	// The old full-page 4x raster overlay added well over 50 KB even for text-only pages.
	if grown := len(stamped) - len(data); grown > 15_000 {
		t.Fatalf("10 text values grew the PDF by %d bytes; expected vector text to stay small", grown)
	}
	content := pageContent(t, stamped, 1)
	for i := 1; i <= 10; i++ {
		if !strings.Contains(content, fmt.Sprintf("Value number %d", i)) {
			t.Fatalf("value %d missing from page text", i)
		}
	}
}

func TestStampNonLatinTextFallsBackToImage(t *testing.T) {
	data, err := Sample(1)
	if err != nil {
		t.Fatal(err)
	}
	if !coreFontEncodable("José Müller-Lüdenscheidt") || coreFontEncodable("محمد") || coreFontEncodable("王小明") {
		t.Fatal("coreFontEncodable misclassified text")
	}
	stamped, err := StampFields(data, []Stamp{{Page: 1, X: 20, Y: 30, Width: 40, Height: 3, Text: "王小明"}})
	if err != nil {
		t.Fatal(err)
	}
	if len(stamped) <= len(data) {
		t.Fatal("non-Latin value was not stamped")
	}
}

func TestStampTextShrinksToFit(t *testing.T) {
	long := strings.Repeat("Wide text ", 8)
	short := layoutVectorText("Hi", 842, 100, 100, 60, 20)
	shrunk := layoutVectorText(long, 842, 100, 100, 60, 20)
	if short.Size != maxTextSize {
		t.Fatalf("short text size %d, want %d", short.Size, maxTextSize)
	}
	if shrunk.Size >= short.Size || shrunk.Size < minTextSize {
		t.Fatalf("long text size %d should shrink below %d but not under %d", shrunk.Size, short.Size, minTextSize)
	}
}
