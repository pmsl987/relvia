// Command kingfisher-desktop runs Kingfisher as a native desktop application.
// The Wails shell only hosts the window and bridges native capabilities;
// all business logic lives behind the shared service layer.
package main

import (
	"log"
	"os"
	"path/filepath"

	"github.com/wailsapp/wails/v3/pkg/application"

	kingfisherapp "github.com/ykan821/kingfisher/internal/app"
	kingfisherwails "github.com/ykan821/kingfisher/internal/transport/wails"
)

func main() {
	dataDir, err := defaultDataDir()
	if err != nil {
		log.Fatal(err)
	}
	kingfisher, err := kingfisherapp.New(dataDir)
	if err != nil {
		log.Fatal(err)
	}
	defer func() {
		if err := kingfisher.Close(); err != nil {
			log.Printf("close store: %v", err)
		}
	}()

	app := application.New(kingfisherwails.Options(kingfisher))
	app.Window.NewWithOptions(application.WebviewWindowOptions{
		Name:   "main",
		Title:  "Kingfisher",
		Width:  1280,
		Height: 800,
	})
	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}

func defaultDataDir() (string, error) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "kingfisher"), nil
}
