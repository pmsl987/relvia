// Dev-only alias target for the desktop runtime URL (see vite.config.ts):
// an empty module keeps vite's import analysis happy in browser mode,
// leaving window._wails undefined so the rpc client falls back to HTTP.
export {}
