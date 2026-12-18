// Command relvia-desktop runs Relvia as a native desktop application.
// The Wails shell only hosts the window and bridges native capabilities;
// all business logic lives behind the shared service layer.
package main

import (
	"log"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"

	relviaapp "github.com/ykan821/relvia/internal/app"
	relviahttp "github.com/ykan821/relvia/internal/transport/http"
	relviawails "github.com/ykan821/relvia/internal/transport/wails"
)

func main() {
	relvia, err := relviaapp.New(relviaapp.DefaultDataDir())
	if err != nil {
		log.Fatal(err)
	}
	defer func() {
		if err := relvia.Close(); err != nil {
			log.Printf("close store: %v", err)
		}
	}()

	bridge := relviawails.NewBridge(relviahttp.NewAppDispatcher(relvia))
	app := application.New(relviawails.Options(bridge))
	window := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Name:   "main",
		Title:  "Relvia",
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
