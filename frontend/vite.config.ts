import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [vue(), tailwindcss()],
  build: {
    // Output into the Go package so it can be embedded at build time.
    outDir: '../internal/transport/http/dist',
    emptyOutDir: true,
  },
  server: {
    proxy: {
      '/rpc': 'http://127.0.0.1:8787',
    },
  },
})
