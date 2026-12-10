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
    // 5173 carries a persistent self-claimed port exclusion (admin:
    // `netsh int ipv4 add excludedportrange protocol=tcp
    // startport=5173 numberofports=1`) so Hyper-V's boot-time dynamic
    // ranges can never take it. LAN-exposed on purpose (other devices
    // open the app through this port); /rpc proxies to the loopback-only
    // backend, so the database port stays local.
    host: true,
    proxy: {
      '/rpc': 'http://127.0.0.1:8787',
      '/export/download': 'http://127.0.0.1:8787',
    },
  },
}))
