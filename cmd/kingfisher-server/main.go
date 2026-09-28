// Command kingfisher-server runs Kingfisher as a self-hosted web service.
package main

import (
	"context"
	"flag"
	"log/slog"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"

	kingfisherapp "github.com/ykan821/kingfisher/internal/app"
	kingfisherhttp "github.com/ykan821/kingfisher/internal/transport/http"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8787", "listen address")
	dataDir := flag.String("data", defaultDataDir(), "data directory")
	flag.Parse()

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	application, err := kingfisherapp.New(*dataDir)
	if err != nil {
		slog.Error("assemble application", "err", err)
		os.Exit(1)
	}
	defer func() {
		if err := application.Close(); err != nil {
			slog.Error("close store", "err", err)
		}
	}()

	server := kingfisherhttp.New(application, *addr)
	if err := server.Run(ctx); err != nil {
		slog.Error("server exited", "err", err)
		os.Exit(1)
	}
}

func defaultDataDir() string {
	if dir, err := os.UserConfigDir(); err == nil {
		return filepath.Join(dir, "kingfisher")
	}
	return "data"
}
