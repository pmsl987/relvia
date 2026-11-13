// Command kingfisher-server runs Kingfisher as a self-hosted web service.
package main

import (
	"context"
	"flag"
	"log/slog"
	"net"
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

	// Fail fast when the port is held by a previous instance instead of
	// lingering silently (dev habit: stale processes on 8787 caused five
	// debugging detours already).
	if err := kingfisherhttp.ClaimPort(*addr, *dataDir); err != nil {
		slog.Error("claim port", "err", err)
		os.Exit(1)
	}
	defer kingfisherhttp.ReleasePidFile(*dataDir)

	// A non-loopback bind puts the RPC — and every saved connection's
	// reach — on the network, and there is no authentication yet.
	if host, _, splitErr := net.SplitHostPort(*addr); splitErr != nil || !isLoopbackBind(host) {
		slog.Warn("non-loopback bind: no authentication; anyone who can reach this address can use the server", "addr", *addr)
	}

	server := kingfisherhttp.New(application, *addr)
	if err := server.Run(ctx); err != nil {
		slog.Error("server exited", "err", err)
		os.Exit(1)
	}
}

// isLoopbackBind reports whether the listen host stays on this machine;
// an empty host (":port") binds every interface.
func isLoopbackBind(host string) bool {
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}
