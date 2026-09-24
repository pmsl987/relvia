// Package domain holds the core vocabulary types shared across layers.
// It must stay dependency-free: no imports from sibling packages.
package domain

// Version is the application version, managed at release time.
const Version = "0.0.0-dev"

// Pong is the response payload of system.Ping.
type Pong struct {
	Version string `json:"version"`
}
