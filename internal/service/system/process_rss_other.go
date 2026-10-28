//go:build !windows && !linux

package system

// processRSS is unimplemented on this platform.
func processRSS() uint64 { return 0 }
