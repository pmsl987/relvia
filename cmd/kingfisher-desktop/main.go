// Command kingfisher-desktop runs Kingfisher as a native desktop application.
// The Wails shell only hosts the window and bridges native capabilities;
// all business logic lives behind the shared service layer.
package main

import (
	"log"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"

	kingfisherapp "github.com/ykan821/kingfisher/internal/app"
	kingfisherhttp "github.com/ykan821/kingfisher/internal/transport/http"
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

	bridge := kingfisherwails.NewBridge(kingfisherhttp.NewAppDispatcher(kingfisher))
	app := application.New(kingfisherwails.Options(bridge))
	window := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Name:   "main",
		Title:  "Kingfisher",
		Width:  1280,
		Height: 800,
		// The layouts degrade gracefully but not infinitely — below
		// this the action row and dialogs cramp.
		MinWidth:  960,
		MinHeight: 640,
	})
	// The native close asks the frontend first; AllowClose (the
	// confirmed path) closes for real.
	bridge.BindWindow(window)
	window.RegisterHook(events.Common.WindowClosing, bridge.WindowClosingHook)
	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}
