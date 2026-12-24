// Package static embeds static CSS, JavaScript, icon, and offline fallback assets into the Go binary.
package static

import (
	"crypto/sha256"
	"embed"
	"fmt"
)

// FS holds embedded static assets (/static/*).
//
//go:embed *.css *.js *.svg *.png *.html
var FS embed.FS

// ServiceWorkerJS holds the root-scoped service worker script served at /sw.js.
//
//go:embed sw.js
var ServiceWorkerJS []byte

// URL returns the path of an embedded asset with a hash of its content. Browsers cache assets
// for an hour, and must not combine a new page with the scripts of an older version.
func URL(name string) (string, error) {
	content, err := FS.ReadFile(name)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("/static/%s?v=%.8x", name, sha256.Sum256(content)), nil
}
