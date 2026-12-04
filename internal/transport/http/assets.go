package http

import (
	"embed"
	"io/fs"
	"log/slog"
	"net/http"
	"strings"
)

// The frontend build output is embedded here (see frontend/vite.config.ts).
//
//go:embed all:dist
var distFS embed.FS

// AssetsHandler returns the embedded SPA handler, shared with the desktop shell.
func AssetsHandler() http.Handler {
	return spaHandler()
}

// spaHandler serves the embedded frontend with hashed-asset caching:
// hashed asset filenames are immutable, everything else (index.html)
// revalidates so a new build is picked up on the next reload.
func spaHandler() http.Handler {
	sub, err := fs.Sub(distFS, "dist")
	if err != nil {
		panic(err)
	}
	fileServer := http.FileServerFS(sub)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		slog.Debug("asset request", "path", r.URL.Path)
		// Browser mode: the runtime script tag points at a bridge that
		// only exists in the desktop shell; answer with an empty script
		// so the tag stays silent and hasWails() stays false.
		if strings.HasPrefix(r.URL.Path, "/wails/") {
			w.Header().Set("Content-Type", "application/javascript")
			return
		}
		if strings.HasPrefix(r.URL.Path, "/assets/") {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		} else {
			w.Header().Set("Cache-Control", "no-cache")
		}
		if r.URL.Path != "/" {
			if _, err := fs.Stat(sub, r.URL.Path[1:]); err != nil {
				// SPA fallback: unknown paths serve index.html
				r.URL.Path = "/"
			}
		}
		fileServer.ServeHTTP(w, r)
	})
}
