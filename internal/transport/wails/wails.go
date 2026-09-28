// Package wails adapts services to the Wails desktop shell: it registers
// the assembled services as bindings and keeps the error contract
// ({code, params}) intact across IPC.
package wails

import (
	"encoding/json"
	"errors"

	"github.com/wailsapp/wails/v3/pkg/application"

	"github.com/ykan821/kingfisher/internal/app"
	"github.com/ykan821/kingfisher/internal/domain"
	kingfisherhttp "github.com/ykan821/kingfisher/internal/transport/http"
)

// Options builds the Wails application options for the assembled services.
func Options(a *app.App) application.Options {
	return application.Options{
		Name: "Kingfisher",
		Services: []application.Service{
			// One bridge binding covers every wire method; the shared
			// dispatcher is the same one the HTTP transport uses.
			application.NewService(NewBridge(kingfisherhttp.NewAppDispatcher(a))),
		},
		MarshalError: marshalError,
		Assets: application.AssetOptions{
			Handler: kingfisherhttp.AssetsHandler(),
		},
	}
}

// marshalError serializes coded errors as structured JSON across IPC.
// Returning nil falls back to the default (string) error handling.
func marshalError(err error) []byte {
	var de *domain.Error
	if errors.As(err, &de) {
		if b, merr := json.Marshal(de); merr == nil {
			return b
		}
	}
	return nil
}
