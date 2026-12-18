package domain

// ConnConfig describes a saved database connection. The password is
// assembled at dial time from the secret store and is never persisted
// by the store layer.
type ConnConfig struct {
	ID       string            `json:"id"`
	Name     string            `json:"name"`
	Driver   string            `json:"driver"`
	Host     string            `json:"host"`
	Port     int               `json:"port"`
	User     string            `json:"user"`
	Password string            `json:"password,omitempty"`
	Database string            `json:"database"`
	Params   map[string]string `json:"params,omitempty"`
	// ReadOnly pins the session to server-enforced read-only (the
	// user's choice, e.g. a production connection). Defaults to false:
	// the editor's safety lives in the buffer/apply contract, not in a
	// global write lock.
	ReadOnly bool `json:"readonly,omitempty"`
}

// ConnectionRef names a saved connection by ID.
type ConnectionRef struct {
	ID string `json:"id"`
}

// ConnectionTestResult reports a connectivity probe.
type ConnectionTestResult struct {
	OK        bool  `json:"ok"`
	LatencyMs int64 `json:"latency_ms"`
}
