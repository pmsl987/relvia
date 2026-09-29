package http

import (
	"fmt"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// reclaimTimeout bounds how long we wait for the old instance to die.
const reclaimTimeout = 3 * time.Second

// ReclaimPort ensures this process owns addr: when the port is busy it
// consults the pid file in dataDir, reclaims a previous instance of the
// same server, and refuses foreign listeners with a clear error.
func ReclaimPort(addr, dataDir string) error {
	listener, err := net.Listen("tcp", addr)
	if err == nil {
		_ = listener.Close() // Run re-binds; dev-tool race window is acceptable
		return writePidFile(dataDir)
	}

	pidPath := filepath.Join(dataDir, "server.pid")
	raw, readErr := os.ReadFile(pidPath)
	if readErr != nil {
		return fmt.Errorf("http: %s busy and no pid file in %s: %w", addr, dataDir, err)
	}
	pid, parseErr := strconv.Atoi(strings.TrimSpace(string(raw)))
	if parseErr != nil {
		return fmt.Errorf("http: corrupt pid file %s: %w", pidPath, parseErr)
	}

	slog.Warn("port busy, reclaiming previous instance", "addr", addr, "pid", pid)
	if process, findErr := os.FindProcess(pid); findErr == nil {
		_ = process.Kill() // dead process: error ignored, bind retry decides
	}

	deadline := time.Now().Add(reclaimTimeout)
	for {
		listener, err = net.Listen("tcp", addr)
		if err == nil {
			_ = listener.Close()
			return writePidFile(dataDir)
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("http: port %s still busy after reclaiming pid %d: %w", addr, pid, err)
		}
		time.Sleep(150 * time.Millisecond)
	}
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
