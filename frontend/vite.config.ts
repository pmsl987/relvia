import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig(({ command }) => ({
  plugins: [vue(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      // Dev-only: the desktop runtime URL resolves to an empty stub so
      // import-analysis doesn't fail; the build externalizes it instead
      // (see build.rollupOptions.external).
      ...(command === 'serve' && {
        '/wails/runtime.js': fileURLToPath(
          new URL('./src/wails-runtime-stub.ts', import.meta.url),
        ),
      }),
    },
  },
  build: {
    // Output into the Go package so it can be embedded at build time.
    outDir: '../internal/transport/http/dist',
    emptyOutDir: true,
    rollupOptions: {
      // The Wails runtime bridge is served by the desktop shell's asset
      // server at runtime; it must not be bundled.
      external: ['/wails/runtime.js'],
    },
  },
  server: {
    // LAN-exposed: bind all IPv4 interfaces (explicitly IPv4 — on
    // Windows the default (localhost) can bind ::1 only, and 127.0.0.1
    // browsers/webviews get connection refused). /rpc proxies to the
    // loopback-only backend, so the database port stays local.
    host: '0.0.0.0',
    proxy: {
      '/rpc': 'http://127.0.0.1:8787',
    },
  },
}))
