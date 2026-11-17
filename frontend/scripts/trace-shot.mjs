/**
 * Screenshot the kingfisher tab of a debug-attached Chromium on
 * demand. Writes shot.png next to trace.jsonl and prints the path.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import puppeteer from 'puppeteer-core'

const PORT = process.argv[2] ?? '9222'
const OUT_DIR = path.join(tmpdir(), 'kf-trace')

const browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${PORT}`, defaultViewport: null })
const page = (await browser.pages()).find((candidate) => /localhost:5173|127\.0\.0\.1:5173/.test(candidate.url()))
if (!page) {
  console.error('no 5173 tab found')
  process.exit(1)
}
mkdirSync(OUT_DIR, { recursive: true })
const file = path.join(OUT_DIR, 'shot.png')
writeFileSync(file, Buffer.from(await page.screenshot()))
console.log(file)
await browser.disconnect()
