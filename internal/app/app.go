// Package app is the composition root: it constructs the dependency graph,
// owns the service registry, and manages the application lifecycle.
package app

import (
	"github.com/ykan821/kingfisher/internal/service/system"
)

// App holds every constructed service for registration by transports.
type App struct {
	System *system.Service
}

// New assembles the application.
func New() *App {
	return &App{
		System: system.New(),
	}
}
