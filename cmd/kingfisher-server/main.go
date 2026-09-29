// Command kingfisher-server runs Kingfisher as a self-hosted web service.
package main

import (
	"context"
	"flag"
	"log/slog"
	"os"
	"os/signal"
	"syscall"

	kingfisherapp "github.com/ykan821/kingfisher/internal/app"
	kingfisherhttp "github.com/ykan821/kingfisher/internal/transport/http"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8787", "listen address")
	dataDir := flag.String("data", kingfisherapp.DefaultDataDir(), "data directory")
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

	// Reclaim a previous instance of ourselves before binding (dev habit:
	// stale processes on 8787 caused five debugging detours already).
	if err := kingfisherhttp.ReclaimPort(*addr, *dataDir); err != nil {
		slog.Error("claim port", "err", err)
		os.Exit(1)
	}
	defer kingfisherhttp.ReleasePidFile(*dataDir)

	server := kingfisherhttp.New(application, *addr)
	if err := server.Run(ctx); err != nil {
		slog.Error("server exited", "err", err)
		os.Exit(1)
	}
}
