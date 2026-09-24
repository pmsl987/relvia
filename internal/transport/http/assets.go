package http

import (
	"embed"
	"io/fs"
	"net/http"
)

// The frontend build output is embedded here (see frontend/vite.config.ts).
//
//go:embed all:dist
var distFS embed.FS

// AssetsHandler returns the embedded SPA handler, shared with the desktop shell.
func AssetsHandler() http.Handler {
	return spaHandler()
}

// spaHandler serves the embedded frontend, falling back to index.html
// for unknown paths (SPA routing).
func spaHandler() http.Handler {
	sub, err := fs.Sub(distFS, "dist")
	if err != nil {
		panic(err)
	}
	fileServer := http.FileServerFS(sub)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" {
			if _, err := fs.Stat(sub, r.URL.Path[1:]); err != nil {
				r.URL.Path = "/"
			}
		}
		fileServer.ServeHTTP(w, r)
	})
}
