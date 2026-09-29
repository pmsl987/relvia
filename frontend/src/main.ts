import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import { i18n } from './lib/i18n'
import './style.css'

// Wails runtime bridge (desktop): served by the shell's asset server, it
// defines window._wails before the app makes any rpc call. In browser
// mode the SPA server answers with an empty script — the import resolves
// and the bridge simply stays undefined. Externalized in vite.config.ts.
//
// @ts-expect-error resolved by the desktop shell at runtime, not at build time.
await import('/wails/runtime.js').catch(() => {})

createApp(App).use(createPinia()).use(i18n).mount('#app')
