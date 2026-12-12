// Package web holds the static pages the VPS serves itself. This file owns the
// phone-link pages (Task 5); the login and enrol pages live in sibling files.
package web

import "embed"

// LinkPages is link.html, unlinked.html, their scripts (style and strings are under assets/).
//
//go:embed link.html unlinked.html link.js unlinked.js
var LinkPages embed.FS
