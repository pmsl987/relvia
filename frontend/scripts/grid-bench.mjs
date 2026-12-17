import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { cpus, platform, release, totalmem } from 'node:os'
import { gzipSync } from 'node:zlib'
import { build } from 'vite'
import { launchProbe } from './probe-lib.mjs'
import { report } from './grid-report.mjs'

const quick = process.argv.includes('--quick')
const rounds = quick ? 2 : 3
const steps = quick ? 12 : 30
const sets = {
  normal: [1000, 50],
  wide: [1000, 300],
  wider: [1000, 500],
  million: [1000000, 300],
  dense: [1000000, 400],
  mixed: [1000, 300],
  extreme: [1000000, 1000],
}
const names = quick
  ? ['wide', 'dense']
  : ['mixed', 'wide', 'normal', 'wider', 'million', 'dense', 'extreme']
const id = new Date().toISOString().replaceAll(':', '-')
const dir = '.grid-bench/' + id
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const run = {
  id,
  revision: git('rev-parse', 'HEAD'),
  dirty: !!git('status', '--porcelain'),
  config: {
    version: 1,
    mode: quick ? 'quick' : 'full',
    rounds,
    steps,
    sets,
    build: 'production',
    cpu: cpus()[0].model,
    os: platform() + ' ' + release(),
    memory: totalmem(),
    node: process.version,
    width: 1920,
    height: 1080,
  },
  samples: [],
}

// Only this in-memory build replaces the entry point. No desktop assets or RPC server are needed.
const bundle = await build({
  logLevel: 'error',
  publicDir: false,
  plugins: [
    {
      name: 'grid-bench',
      enforce: 'pre',
      load(file) {
        if (file.replaceAll('\\', '/').endsWith('/src/main.ts'))
          return `
 import { createApp, h, ref, shallowRef } from 'vue'
 import { createPinia } from 'pinia'
 import { Star } from 'lucide-vue-next'
 import Grid from '@/components/grid/Grid.vue'
 import { useGridInstance } from '@/components/grid/controller'
 import { i18n } from '@/lib/i18n'
 import '@/style.css'
 window.fixture={createApp,h,ref,shallowRef,createPinia,Star,Grid,useGridInstance,i18n}`
      },
    },
  ],
  build: {
    write: false,
    rollupOptions: { input: 'src/main.ts', output: { inlineDynamicImports: true } },
  },
})
const assets = new Map(bundle.output.map((a) => ['/' + a.fileName, a]))
const html =
  '<!doctype html><meta charset="utf-8">' +
  bundle.output
    .map((a) =>
      a.isEntry
        ? '<script type="module" src="/' + a.fileName + '"></script>'
        : a.fileName.endsWith('.css')
          ? '<link rel="stylesheet" href="/' + a.fileName + '">'
          : '',
    )
    .join('') +
  '<div id="app"></div>'

// Runs inside Edge. Generate only accessed rows for large virtual datasets.
function prepare({ name, size }) {
  const { createApp, h, ref, shallowRef, createPinia, Star, Grid, useGridInstance, i18n } =
    window.fixture
  const [count, n] = size
  const mixed = name === 'mixed'
  const columns = Array.from({ length: n }, (_, i) => ({
    name: 'c' + i,
    type: 'VARCHAR',
    nullable: true,
  }))
  const makeRow = (r) =>
    columns.map((_, i) => {
      if (mixed)
        switch (i % 10) {
          case 2:
            return r % 2 === 0
          case 3:
            return '2026-12-17'
          case 4:
            return 'alpha'
          case 5:
            return 'star'
          case 6:
            return null
          case 7:
            return '多语言 long text '.repeat(12)
        }
      return r + '-' + i
    })
  const data =
    count <= 1000
      ? Array.from({ length: count }, (_, i) => makeRow(i))
      : new Proxy(new Array(count), {
          get(target, key) {
            if (typeof key === 'string' && /^\d+$/.test(key) && Number(key) < count)
              target[key] ??= makeRow(Number(key))
            return Reflect.get(target, key)
          },
        })
  const rows = shallowRef(data)
  const order = ref(columns.map((c) => c.name))
  const widths = ref(name === 'dense' ? Object.fromEntries(columns.map((c) => [c.name, 72])) : {})
  const edits = []
  let app
  const listeners = new AbortController()
  const state = (window.bench = {
    edits,
    order,
    widths,
    dispose() {
      listeners.abort()
      app?.unmount()
    },
    mount() {
      app?.unmount()
      app = createApp({
        setup() {
          const grid = shallowRef(null)
          const instance = useGridInstance({
            engine: () => grid.value,
            props: () => ({ rows: rows.value, columns, editable: true }),
            events: {
              cellActivate({ row, column }) {
                const next = rows.value.slice()
                next[row] = [...next[row]]
                next[row][column] = !next[row][column]
                rows.value = next
              },
              cellEdit(e) {
                edits.push(e)
                const next = rows.value.slice()
                next[e.row] = [...next[e.row]]
                next[e.row][Number(e.column.slice(1))] = e.text
                rows.value = next
              },
            },
          })
          state.engine = () => grid.value
          return () =>
            h(Grid, {
              ref: grid,
              style: { height: '100vh' },
              instance,
              columns,
              rows: rows.value,
              pinnedColumns: ['c0', 'c1'],
              columnOrder: order.value,
              widthOverrides: widths.value,
              onUpdateWidthOverrides: (w) => (widths.value = w),
              onReorder: (key, before) => {
                const next = order.value.filter((k) => k !== key)
                next.splice(before === null ? next.length : next.indexOf(before), 0, key)
                order.value = next
              },
              cellEditor: mixed
                ? (c) =>
                    ({
                      2: { kind: 'checkbox' },
                      3: 'date',
                      4: { kind: 'combobox', options: ['alpha', 'beta'] },
                    })[Number(c.name.slice(1)) % 10] ?? null
                : undefined,
              cellIcon: mixed
                ? (c) =>
                    Number(c.name.slice(1)) % 10 === 5 ? { icon: Star, class: 'size-3' } : null
                : undefined,
            })
        },
      })
        .use(createPinia())
        .use(i18n)
      app.mount('#app')
    },
    refresh() {
      rows.value = rows.value.map((row, i) => (i === 0 ? ['updated', ...row.slice(1)] : row))
    },
  })
  const tick = () => new Promise((resolve) => requestAnimationFrame(resolve))
  state.settle = async () => {
    await tick()
    await tick()
  }
  for (const type of ['keydown', 'mousedown', 'input', 'wheel', 'pointermove']) {
    document.addEventListener(
      type,
      (e) => {
        const capture = state.capture
        if (!capture) return
        const start = e.timeStamp
        requestAnimationFrame(() => capture.latency.push(performance.now() - start))
      },
      { capture: true, signal: listeners.signal },
    )
  }
  state.start = async (label) => {
    await tick()
    const capture = (state.capture = { frames: [], latency: [], start: performance.now() })
    let previous = capture.start
    const sample = () => {
      if (state.capture !== capture) return
      const now = performance.now()
      capture.frames.push(now - previous)
      previous = now
      requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
    performance.mark(label + '-start')
  }
  state.stop = async (label) => {
    await state.settle()
    const capture = state.capture
    state.capture = null
    performance.mark(label + '-end')
    return {
      frames: capture.frames,
      latency: capture.latency,
      duration: performance.now() - capture.start,
      nodes: document.getElementsByTagName('*').length,
      cells: document.querySelectorAll('[data-cell]').length,
    }
  }
}

const { browser, page } = await launchProbe({ headless: true, ...run.config })
const session = await page.context().newCDPSession(page)
const send = (method, params) => session.send(method, params)
const metrics = async () =>
  Object.fromEntries((await send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]))
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.setDefaultTimeout(6000)
const cell = (r, c) => page.locator('[data-cell="' + r + ',' + c + '"]')
const head = (c) => page.locator('[data-col="' + c + '"]').first()
const key = (k) => page.keyboard.press(k)
const settle = () => page.evaluate(() => window.bench.settle())
const reset = async () => {
  await page.evaluate(() => window.bench.engine().viewport.scrollTo(0, 0))
  await settle()
}
const click = (r, c) => cell(r, c).click()
const mouse = page.mouse
async function drag(from, to) {
  await mouse.move(from.x, from.y)
  await mouse.down()
  try {
    await mouse.move(to.x, to.y, { steps: 10 })
  } finally {
    await mouse.up()
  }
}

async function exercise(name, round) {
  const [count, n] = sets[name]
  const trace = []
  const record = (e) => trace.push(...e.value)
  const file = name + '-' + round + '.json.gz'
  const samples = []
  session.on('Tracing.dataCollected', record)
  await send('Tracing.start', {
    categories: 'devtools.timeline,blink.user_timing,v8',
    transferMode: 'ReportEvents',
  })
  async function measure(label, action, check) {
    const before = await metrics()
    await page.evaluate((k) => window.bench.start(k), label)
    await action()
    const data = await page.evaluate((k) => window.bench.stop(k), label)
    const after = await metrics()
    const valid = await page.evaluate(check, { count, n, label })
    if (!valid || errors.length || !data.frames.length)
      throw Error(name + '/' + label + ' verification failed ' + errors.join('; '))
    const sample = { name, round, label, file, ...data, heap: after.JSHeapUsedSize / 1048576 }
    for (const k of ['ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration'])
      sample[k] = (after[k] - before[k]) * 1000
    samples.push(sample)
  }
  try {
    await measure(
      'mount',
      () => page.evaluate(() => window.bench.mount()),
      () => !!document.querySelector('[data-cell="0,0"]'),
    )
    for (const [label, x, y] of [
      ['vertical', 0, 28],
      ['horizontal', 196, 0],
      ...(quick ? [] : [['fast', 0, 420]]),
    ]) {
      await reset()
      await measure(
        label,
        () =>
          page.evaluate(
            async ({ x, y, steps }) => {
              const v = window.bench.engine().viewport
              for (let i = 0; i < steps; i++) {
                v.scrollBy(x, y)
                await new Promise((r) => requestAnimationFrame(r))
              }
            },
            { x, y, steps },
          ),
        ({ label }) => {
          const v = window.bench.engine().viewport
          const origin = document.querySelector('[data-cell="0,0"]')
          return label === 'horizontal'
            ? v.scrollLeft > 0 &&
                Math.abs(origin.getBoundingClientRect().left - v.getBoundingClientRect().left) < 1
            : v.scrollTop > 0 &&
                !!document.querySelector('[data-cell="' + Math.floor(v.scrollTop / 28) + ',0"]')
        },
      )
    }
    await measure(
      'last',
      () =>
        page.evaluate(() => {
          const v = window.bench.engine().viewport
          v.scrollTo(v.scrollWidth, v.scrollHeight)
        }),
      ({ count, n }) =>
        !!document.querySelector('[data-cell="' + (count - 1) + ',' + (n - 1) + '"]'),
    )
    await reset()
    await mouse.move(1, 1)
    const box = await cell(1, 1).boundingBox()
    await measure(
      'hover',
      async () => {
        for (let i = 0; i < steps; i++) await mouse.move(box.x + 10, box.y + 8 + 28 * (i % 10))
      },
      () => window.bench.engine().hoveredRow() === ((window.benchSteps - 1) % 10) + 1,
    )
    if (!quick && name === 'dense') {
      await measure(
        'sustain',
        () =>
          page.evaluate(async () => {
            const v = window.bench.engine().viewport
            for (let i = 0; i < 180; i++) {
              v.scrollBy(28, 56)
              await new Promise((r) => requestAnimationFrame(r))
            }
          }),
        () => window.bench.engine().viewport.scrollTop === 10080,
      )
    }
    if (count <= 1000) {
      await measure(
        'click',
        async () => {
          await click(1, 1)
          await click(2, 1)
        },
        () => {
          const grid = window.bench.engine()
          window.bench.input = document.activeElement
          return (
            grid.focusedCell?.row === 2 &&
            grid.debugState.editing &&
            window.bench.input instanceof HTMLInputElement
          )
        },
      )
      await measure(
        'keyboard',
        async () => {
          for (let i = 0; i < 8; i++) await key('ArrowDown')
          await key('PageDown')
        },
        () =>
          document.activeElement === window.bench.input &&
          window.bench.engine().focusedCell?.row > 10 &&
          window.bench.engine().viewport.scrollTop > 0,
      )
      await reset()
      await click(1, 1)
      await measure(
        'edit',
        async () => {
          await key('F2')
          await page.keyboard.type('relvia')
          await key('Enter')
        },
        () =>
          window.bench.edits.at(-1)?.text === '1-1relvia' &&
          !window.bench.engine().debugState.editing,
      )
      await measure(
        'cancel',
        async () => {
          await cell(3, 1).dblclick()
          await page.keyboard.type('abort')
          await key('Escape')
        },
        () =>
          !window.bench.engine().debugState.editing && window.bench.edits.at(-1)?.text === '3-1',
      )
      await measure(
        'select',
        () => drag({ x: box.x + 12, y: box.y + 8 }, { x: box.x + 420, y: box.y + 232 }),
        () => window.bench.engine().debugState.selectedCellsSize > 8,
      )
      if (!quick) {
        await page.evaluate(() => {
          window.bench.previousSize = window.bench.engine().debugState.selectedCellsSize
        })
        await measure(
          'multi',
          () => cell(15, 1).click({ modifiers: ['Control'] }),
          () =>
            window.bench.engine().debugState.selectedCellsSize === window.bench.previousSize + 1,
        )
        await measure(
          'edgeSelect',
          async () => {
            await mouse.move(box.x + 8, box.y + 10)
            await mouse.down()
            try {
              await mouse.move(box.x + 60, 1078, { steps: 10 })
              await page.waitForFunction(() => window.bench.engine().viewport.scrollTop > 60)
            } finally {
              await mouse.up()
            }
          },
          () => window.bench.engine().debugState.selectedCellsSize > 30,
        )
        await reset()
        await click(5, 1)
        await key('Escape')
        await measure(
          'all',
          () => key('Control+a'),
          ({ count, n }) => window.bench.engine().debugState.selectedCellsSize === count * n,
        )
        await click(2, 1)
        const h = await head(2).boundingBox()
        await measure(
          'resize',
          () => drag({ x: h.x + h.width - 2, y: h.y + 8 }, { x: h.x + h.width + 58, y: h.y + 8 }),
          () => window.bench.widths.value.c2 > 200,
        )
        await measure(
          'autofit',
          () => head(2).dblclick(),
          () => window.bench.widths.value.c2 < 260,
        )
        const src = await head(2).boundingBox(),
          dst = await head(4).boundingBox()
        await measure(
          'reorder',
          () => drag({ x: src.x + 15, y: src.y + 8 }, { x: dst.x + 120, y: dst.y + 8 }),
          () => window.bench.order.value[2] !== 'c2',
        )
        await page.waitForTimeout(220)
        await measure(
          'refresh',
          () => page.evaluate(() => window.bench.refresh()),
          () => document.querySelector('[data-cell="0,0"]').textContent.includes('updated'),
        )
        if (name === 'mixed') {
          await measure(
            'checkbox',
            () => click(1, 2),
            () =>
              document
                .querySelector('[data-cell="1,2"] [role=checkbox]')
                ?.getAttribute('aria-checked') === 'true',
          )
          for (const [c, label] of [
            [3, 'date'],
            [4, 'combo'],
          ]) {
            await measure(
              label,
              async () => {
                await click(1, c)
                if (!(await page.evaluate(() => window.bench.engine().debugState.editing)))
                  await key('F2')
                if (!(await page.locator('body > .z-40 button').count()))
                  await page.locator('[data-grid-editor] button').click()
              },
              () => !!document.querySelector('body > .z-40 button'),
            )
            await key('Escape')
            await key('Escape')
          }
        }
        if (name === 'normal') {
          await measure(
            'remount',
            () =>
              page.evaluate(async () => {
                for (let i = 0; i < 5; i++) {
                  window.bench.mount()
                  await window.bench.settle()
                }
              }),
            () => document.querySelectorAll('[data-cell="0,0"]').length === 1,
          )
        }
      }
    }
  } finally {
    const done = new Promise((resolve) => session.once('Tracing.tracingComplete', resolve))
    await send('Tracing.end')
    await done
    session.off('Tracing.dataCollected', record)
    writeFileSync(dir + '/' + file, gzipSync(JSON.stringify({ traceEvents: trace })))
  }
  for (const s of samples) {
    const time = (suffix) => trace.find((e) => e.name === s.label + suffix)?.ts
    const start = time('-start'),
      end = time('-end')
    if (!(end > start)) throw Error('Missing trace markers for ' + s.label)
    const events = trace.filter((e) => e.ts >= start && e.ts < end && e.ph === 'X')
    const gc = events.filter((e) => ['MinorGC', 'MajorGC'].includes(e.name))
    s.gc = gc.length
    s.gcMs = gc.reduce((t, e) => t + e.dur / 1000, 0)
    s.paint = events.filter((e) => e.name === 'Paint').reduce((t, e) => t + e.dur / 1000, 0)
    run.samples.push(s)
  }
}

try {
  mkdirSync(dir, { recursive: true })
  console.log(dir)
  await send('Performance.enable')
  await page.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: html })
    const asset = assets.get(path)
    if (!asset) return route.abort()
    return route.fulfill({
      contentType: asset.isEntry
        ? 'text/javascript'
        : path.endsWith('.css')
          ? 'text/css'
          : 'application/octet-stream',
      body: asset.code ?? asset.source,
    })
  })
  await page.goto('http://localhost/')
  await page.waitForFunction(() => !!window.fixture)
  run.config.browser = browser.version()
  run.config.dpr = await page.evaluate(() => devicePixelRatio)
  for (const name of names) {
    await page.evaluate(prepare, { name, size: sets[name] })
    await page.evaluate(async (steps) => {
      window.benchSteps = steps
      window.bench.mount()
      await document.fonts.ready
      await window.bench.settle()
    }, steps)
    for (let round = 1; round <= rounds; round++) {
      console.log(name, round)
      await page.evaluate(() => window.bench.dispose())
      await page.evaluate(prepare, { name, size: sets[name] })
      await exercise(name, round)
    }
    if (name !== names.at(-1)) {
      await page.reload()
      await page.waitForFunction(() => !!window.fixture)
    }
  }
  writeFileSync(dir + '/results.json', JSON.stringify(run))
  report(run)
} finally {
  await browser.close()
}
