import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'vite'

// Run the binary directly so shutdown targets only the child we started.
const backend = spawn('./tmp/relvia-dev' + (process.platform === 'win32' ? '.exe' : ''), [
  '-addr', '127.0.0.1:8787', '-data', './tmp/dev-data',
], { stdio: 'inherit' })

let stopping = false
function stop() {
  stopping = true
  if (backend.exitCode === null && backend.signalCode === null) backend.kill()
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)

const closed = once(backend, 'close')
let frontend
try {
  await once(backend, 'spawn')
  frontend = await createServer({ root: 'frontend' })
  if (!stopping && backend.exitCode === null) {
    await frontend.listen()
    frontend.printUrls()
  }
  const [code] = await closed
  if (!stopping) process.exitCode = code ?? 1
} finally {
  stop()
  await frontend?.close()
}
