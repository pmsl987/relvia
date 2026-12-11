package domain

// Version is the application version, managed at release time.
const Version = "0.0.0-dev"

// Pong is the response payload of system.Ping.
type Pong struct {
	Version string `json:"version"`
}

// MemoryStats is the process memory usage reported by system.Memory.
type MemoryStats struct {
	// RssBytes is the OS view of the resident set (0 when the platform
	// reader is unimplemented).
	RssBytes  uint64 `json:"rss_bytes"`
	HeapBytes uint64 `json:"heap_bytes"`
}

// DocumentsDirResult is the machine's default landing directory for
// user files, as system.DocumentsDir resolves it. An empty dir means
// no valid candidate was found.
type DocumentsDirResult struct {
	Dir string `json:"dir"`
}
