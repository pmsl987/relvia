import { readFileSync, statSync, writeFileSync } from 'node:fs'

const dist = new URL('../../internal/transport/http/dist/', import.meta.url)
// Vite empties dist before building. Keep the tracked placeholder for go:embed.
writeFileSync(new URL('.gitkeep', dist), '')
const html = readFileSync(new URL('index.html', dist), 'utf8')
const assets = [...html.matchAll(/(?:src|href)=["']\/(assets\/[^"'?#]+)["'?#]/g)]
if (!assets.some(([, path]) => path.endsWith('.js'))) {
  throw new Error('The built index.html has no JavaScript entry point.')
}
for (const [, path] of assets) {
  const file = statSync(new URL(path, dist))
  if (!file.isFile() || !file.size) throw new Error(`Empty or invalid asset: ${path}`)
}
