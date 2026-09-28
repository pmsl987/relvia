// Command kingfisher-desktop runs Kingfisher as a native desktop application.
// The Wails shell only hosts the window and bridges native capabilities;
// all business logic lives behind the shared service layer.
package main

import (
	"log"

	"github.com/wailsapp/wails/v3/pkg/application"

	kingfisherapp "github.com/ykan821/kingfisher/internal/app"
	kingfisherwails "github.com/ykan821/kingfisher/internal/transport/wails"
)

func main() {
	kingfisher, err := kingfisherapp.New(kingfisherapp.DefaultDataDir())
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
