package web

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// scaleBlock returns the part of a tokens.css between the scale markers (spacing, type, radius,
// tap size). The same block lives in the chat, VPS and PC dashboard token files.
func scaleBlock(t *testing.T, name string, css []byte) string {
	t.Helper()
	s := string(css)
	a := strings.Index(s, "/* scale:begin")
	b := strings.Index(s, "/* scale:end */")
	if a < 0 || b < a {
		return ""
	}
	return strings.ReplaceAll(s[a:b], "\r\n", "\n")
}

// The VPS pages reuse the PC stylesheets. scripts/sync-assets.ps1 copies them;
// this test fails when someone edits one side and forgets to copy. base.css must match byte for
// byte; tokens.css must carry the same scale block (colours may differ while the PC dashboard
// is restyled by its own change).
func TestAssetCopiesMatchPCSource(t *testing.T) {
	for _, name := range []string{"tokens.css", "base.css"} {
		src := filepath.Join("..", "..", "..", "src", "ParentalControl.Service", "wwwroot", "css", name)
		want, err := os.ReadFile(src)
		if err != nil {
			t.Fatalf("read PC source %s: %v (run from server/internal/web)", name, err)
		}
		got, err := os.ReadFile(filepath.Join("assets", "css", name))
		if err != nil {
			t.Fatalf("read asset copy %s: %v", name, err)
		}
		if name == "tokens.css" {
			mine := scaleBlock(t, name, got)
			if mine == "" {
				t.Fatalf("%s has no scale block", name)
			}
			if theirs := scaleBlock(t, name, want); theirs != "" && theirs != mine {
				t.Fatalf("%s: the scale block differs from the PC source", name)
			}
			continue
		}
		if !bytes.Equal(got, want) {
			t.Fatalf("%s differs from the PC source; run server/scripts/sync-assets.ps1", name)
		}
	}
}

// The chat app and the VPS pages share one token file, and one base file.
func TestChatAndWebTokensAreIdentical(t *testing.T) {
	for _, name := range []string{"tokens.css", "base.css"} {
		chat, err := os.ReadFile(filepath.Join("..", "chat", "ui", "assets", "css", name))
		if err != nil {
			t.Fatal(err)
		}
		web, err := os.ReadFile(filepath.Join("assets", "css", name))
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(chat, web) {
			t.Fatalf("%s differs between the chat app and the VPS pages", name)
		}
	}
}

// One date and time helper (X-08) serves the chat app, the family screens and the VPS pages;
// the three copies must stay byte for byte the same.
func TestDateHelperCopiesAreIdentical(t *testing.T) {
	paths := []string{
		filepath.Join("..", "chat", "ui", "assets", "js", "datefmt.js"),
		filepath.Join("..", "family", "ui", "assets", "js", "datefmt.js"),
		filepath.Join("assets", "js", "datefmt.js"),
	}
	first, err := os.ReadFile(paths[0])
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range paths[1:] {
		b, err := os.ReadFile(p)
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(first, b) {
			t.Fatalf("%s differs from %s", p, paths[0])
		}
	}
}
