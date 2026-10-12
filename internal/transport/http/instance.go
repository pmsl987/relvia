package http

import (
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// ClaimPort verifies addr is bindable and records this process in the pid
// file. A busy port is a hard error with an actionable hint — we never
// kill by PID number: a recycled PID would terminate an unrelated process,
// and os.FindProcess cannot prove process identity on Windows (it never
// fails), so ownership cannot be verified portably.
func ClaimPort(addr, dataDir string) error {
	listener, err := net.Listen("tcp", addr)
	if err == nil {
		_ = listener.Close() // Run re-binds; dev-tool race window is acceptable
		return writePidFile(dataDir)
	}

	hint := "no pid file found — another process owns the port"
	if raw, readErr := os.ReadFile(filepath.Join(dataDir, "server.pid")); readErr == nil {
		if pid, parseErr := strconv.Atoi(strings.TrimSpace(string(raw))); parseErr == nil {
			hint = fmt.Sprintf("previous instance recorded pid %d — stop it or remove the pid file", pid)
		}
	}
	return fmt.Errorf("http: port %s busy (%s): %w", addr, hint, err)
}

// ReleasePidFile removes the pid file on shutdown (best-effort).
func ReleasePidFile(dataDir string) {
	_ = os.Remove(filepath.Join(dataDir, "server.pid"))
}

func writePidFile(dataDir string) error {
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return fmt.Errorf("http: create data dir: %w", err)
	}
	pid := strconv.Itoa(os.Getpid())
	if err := os.WriteFile(filepath.Join(dataDir, "server.pid"), []byte(pid), 0o600); err != nil {
		return fmt.Errorf("http: write pid file: %w", err)
	}
	return nil
}
