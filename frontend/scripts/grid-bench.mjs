import { SourceMap } from 'node:module'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { cpus, platform, release, totalmem } from 'node:os'
import { gzipSync } from 'node:zlib'
import { build } from 'vite'
import { launchProbe } from './probe-lib.mjs'
import { FRAME_BUDGET_MS, continuous, quantile, report } from './grid-report.mjs'

const profiling = process.argv.includes('--profile')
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
    // 2: scroll scenarios pace at a real fling (~10 rows / ~2 columns per
    //    frame) — 1.x coasted between window swaps and never saw their cost.
    version: 2,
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
// Inject counters only in the diagnostic build. Parse function bodies so overloads,
// multiline signatures and object return types do not alter the insertion points.
async function instrumentation() {
  const { default: ts } = await import('typescript')
  const targets = {
    'Grid.vue': [
      'cellClasses',
      'cellIconEntry',
      'previewText',
      'cellShadow',
      'rowTint',
      'cellAt',
      'displayOrder',
      'onScroll',
    ],
    'GridCanvas.vue': ['draw'],
    'cellSelection.ts': ['cellSetAdd', 'cellSetHas', 'cellSetSize'],
    'interaction/useCellInteraction.ts': ['rectangleCells', 'expandSelection', 'commitEdit'],
  }
  return {
    name: 'grid-instrumentation',
    enforce: 'pre',
    transform(source, id) {
      const path = id.split('/src/components/grid/')[1]
      const wanted = targets[path]
      if (!wanted) return
      const vue = path === 'Grid.vue' || path === 'GridCanvas.vue'
      const start = vue ? source.indexOf('>', source.indexOf('<script setup')) + 1 : 0
      const end = vue ? source.indexOf('</script>', start) : source.length
      let code = source.slice(start, end)
      const file = ts.createSourceFile('grid.ts', code, ts.ScriptTarget.Latest)
      const edits = []
      const found = new Set()
      function visit(node) {
        if (ts.isFunctionDeclaration(node) && node.body && wanted.includes(node.name?.text)) {
          const name = node.name.text
          found.add(name)
          edits.push(
            [
              node.body.getStart(file) + 1,
              `const metric=window.bench?.capture?.calls.${name};if(metric)metric.count++;const started=metric?performance.now():0;try{`,
            ],
            [node.body.end - 1, '}finally{if(metric)metric.ms+=performance.now()-started}'],
          )
        }
        ts.forEachChild(node, visit)
      }
      visit(file)
      for (const k of wanted) if (!found.has(k)) throw Error('Missing profile target ' + k)
      for (const [index, insert] of edits.sort((a, b) => b[0] - a[0]))
        code = code.slice(0, index) + insert + code.slice(index)
      const track = (keys) =>
        `for(const [name,source] of Object.entries({${keys}}))watch(source,()=>{const c=window.bench?.capture;if(c)c.changes[name]=(c.changes[name]??0)+1},{flush:'sync'})`
      if (path.endsWith('useCellInteraction.ts')) {
        const where = code.lastIndexOf('  return {')
        if (where < 0) throw Error('Missing interaction setup')
        code =
          code.slice(0, where) +
          track('focusedCell,editing,editDraft,selectionExtent,selectedCells') +
          '\n' +
          code.slice(where)
      }
      if (path === 'Grid.vue')
        code +=
          '\n' +
          track('hoveredRow,scrollLeft') +
          `
 window.bench.watched=new Map(Object.entries({hoveredRow,focusedCell,editing,editDraft,selectedCells,scrollLeft,gridCells,shownColumns,selectionBox,virtualizer,editorCell}).map(([key,val])=>[val,key]))
 `
      return source.slice(0, start) + code + source.slice(end)
    },
    targets: Object.values(targets).flat(),
  }
}

async function bundleGrid(debug) {
  // Counters ship in every bundle: an uncaptured call costs two optional
  // chains, and the results run captures only the canvas draw.
  const plugin = await instrumentation()
  const bundle = await build({
    define: debug ? { 'process.env.NODE_ENV': JSON.stringify('development') } : undefined,
    logLevel: 'error',
    publicDir: false,
    plugins: [
      plugin,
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
 window.fixture={debug:${debug},createApp,h,ref,shallowRef,createPinia,Star,Grid,useGridInstance,i18n}`
        },
      },
    ],
    build: {
      sourcemap: profiling && !debug ? 'hidden' : false,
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

  const entry = bundle.output.find((a) => a.isEntry)
  return {
    assets,
    html,
    entry: entry.fileName,
    map: entry.map ? new SourceMap(entry.map) : null,
    targets: plugin?.targets ?? [],
  }
}
let bundle = await bundleGrid(false)
// Runs inside Edge. Generate only accessed rows for large virtual datasets.
// region selects the body renderer ('dom' | 'canvas') — the phase-4 A/B.
function prepare({ name, size, width, pins, region }) {
  const { createApp, h, ref, shallowRef, createPinia, Star, Grid, useGridInstance, i18n } =
    window.fixture
  const [count, n] = size
  const base = name.replace(/-canvas$/, '')
  const mixed = base === 'mixed'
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
  const widths = ref(
    width === 72 || base === 'dense' ? Object.fromEntries(columns.map((c) => [c.name, 72])) : {},
  )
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
              ...(region === 'canvas' ? { dataRegion: 'canvas' } : {}),
              pinnedColumns: pins ? columns.slice(0, pins).map((c) => c.name) : ['c0', 'c1'],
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
      if (window.fixture.debug)
        app.mixin({
          beforeUpdate() {
            const c = state.capture
            if (!c) return
            c.updates++
            const component = this.$.type
            const name = component.name ?? component.__name ?? 'anonymous'
            c.components[name] = (c.components[name] ?? 0) + 1
          },
          renderTriggered(e) {
            const c = state.capture
            if (!c) return
            const key = state.watched?.get(e.target) ?? String(e.key ?? e.type ?? '间接通知')
            c.triggers[key] = (c.triggers[key] ?? 0) + 1
          },
        })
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
    // Only the canvas draw is captured: the other instrumented wrappers
    // see no metric and stay at optional-chain cost.
    const capture = (state.capture = {
      frames: [],
      latency: [],
      start: performance.now(),
      calls: { draw: { count: 0, ms: 0 } },
      changes: {},
      triggers: {},
    })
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
    if (capture.calls) {
      const { calls, updates, components, changes, triggers, mutations } = capture
      state.counts = { calls, updates, components, changes, triggers, mutations }
    }
    state.capture = null
    performance.mark(label + '-end')
    return {
      frames: capture.frames,
      latency: capture.latency,
      duration: performance.now() - capture.start,
      nodes: document.getElementsByTagName('*').length,
      cells: document.querySelectorAll('[data-cell]').length,
      counts: state.counts ?? null,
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
  const canvas = name.endsWith('-canvas')
  const [count, n] = sets[name.replace(/-canvas$/, '')]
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
    const valid = await page.evaluate(check, { count, n, label, canvas })
    if (!valid || errors.length || !data.frames.length)
      throw Error(name + '/' + label + ' verification failed ' + errors.join('; '))
    const sample = { name, round, label, file, ...data, heap: after.JSHeapUsedSize / 1048576 }
    sample.p95 = quantile(data.frames, 0.95)
    if (continuous.has(label) && sample.p95 > FRAME_BUDGET_MS) sample.overBudget = true
    for (const k of ['ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration'])
      sample[k] = (after[k] - before[k]) * 1000
    samples.push(sample)
  }
  try {
    await measure(
      'mount',
      () => page.evaluate(() => window.bench.mount()),
      ({ canvas }) => {
        if (!canvas) return !!document.querySelector('[data-cell="0,0"]')
        const c = document.querySelector('canvas')
        const v = window.bench.engine().viewport
        if (!c) throw Error('no canvas element')
        if (!(c.width > 0)) throw Error('canvas bitmap empty')
        const t = c.style.transform
        const want = `translate(${v.scrollLeft}px, ${v.scrollTop}px)`
        if (t !== want) throw Error('canvas transform ' + JSON.stringify(t) + ' != ' + want)
        return true
      },
    )
    // Window-swap pacing: a real fling moves ~10 rows or ~2 columns per
    // frame, so every frame re-renders the virtual window. One-row steps
    // coast between window swaps and never see that cost.
    for (const [label, x, y] of [
      ['vertical', 0, 280],
      ['horizontal', 350, 0],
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
        ({ label, canvas }) => {
          const v = window.bench.engine().viewport
          if (canvas) {
            const c = document.querySelector('canvas')
            const glued =
              !!c &&
              c.width > 0 &&
              c.style.transform === `translate(${v.scrollLeft}px, ${v.scrollTop}px)`
            return label === 'horizontal' ? v.scrollLeft > 0 && glued : v.scrollTop > 0 && glued
          }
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
      ({ count, n, canvas }) => {
        if (!canvas)
          return !!document.querySelector('[data-cell="' + (count - 1) + ',' + (n - 1) + '"]')
        const v = window.bench.engine().viewport
        const c = document.querySelector('canvas')
        if (v.scrollTop <= 0) throw Error('scrollTop ' + v.scrollTop)
        // The clamped stop sits a scrollbar-gutter short of the exact
        // maximum — assert arrival, not the exact pixel.
        if (Math.abs(v.scrollTop - (v.scrollHeight - v.clientHeight)) > 20)
          throw Error('scrollTop ' + v.scrollTop + ' vs max ' + (v.scrollHeight - v.clientHeight))
        if (Math.abs(v.scrollLeft - (v.scrollWidth - v.clientWidth)) > 20)
          throw Error('scrollLeft ' + v.scrollLeft + ' vs max ' + (v.scrollWidth - v.clientWidth))
        // Large pixel values serialize in exponent notation on readback —
        // compare the numbers with a magnitude-scaled tolerance.
        const t = (c && c.style.transform) || ''
        const m = /translate\((-?[\d.e+-]+)px,\s*(-?[\d.e+-]+)px\)/.exec(t)
        const tol = (x) => Math.max(1, Math.abs(x) * 1e-5)
        if (
          !m ||
          Math.abs(+m[1] - v.scrollLeft) > tol(v.scrollLeft) ||
          Math.abs(+m[2] - v.scrollTop) > tol(v.scrollTop)
        )
          throw Error(
            'canvas transform ' + JSON.stringify(t) + ' vs viewport ' + v.scrollLeft + ', ' + v.scrollTop,
          )
        return true
      },
    )
    const boxOf = (r, c) =>
      canvas
        ? page.evaluate(
            ([r, c]) => {
              const header = document.querySelector('[data-col="' + c + '"]')
              const viewport = document.querySelector('.overflow-auto[tabindex="-1"]')
              if (!header || !viewport) return null
              const hb = header.getBoundingClientRect()
              const vb = viewport.getBoundingClientRect()
              return {
                x: hb.left,
                y: vb.top + r * 28 - viewport.scrollTop,
                width: hb.width,
                height: 28,
              }
            },
            [r, c],
          )
        : cell(r, c).boundingBox()
    const clickCellAt = async (r, c) => {
      const b = await boxOf(r, c)
      await mouse.click(b.x + Math.min(20, b.width / 2), b.y + 14)
    }
    await reset()
    await mouse.move(1, 1)
    const box = await boxOf(1, 1)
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
              v.scrollBy(280, 560)
              await new Promise((r) => requestAnimationFrame(r))
            }
          }),
        () => window.bench.engine().viewport.scrollTop === 100800,
      )
    }
    if (count <= 1000) {
      await measure(
        'click',
        async () => {
          if (canvas) {
            await clickCellAt(1, 1)
            await clickCellAt(2, 1)
          } else {
            await click(1, 1)
            await click(2, 1)
          }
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
      if (canvas) await clickCellAt(1, 1)
      else await click(1, 1)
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
          if (canvas) {
            const b = await boxOf(3, 1)
            await mouse.dblclick(b.x + Math.min(20, b.width / 2), b.y + 14)
          } else {
            await cell(3, 1).dblclick()
          }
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

// Weight each leaf sample by its elapsed interval. Charge each ancestor only once
// per sample, including recursive Vue patch calls.
function summarizeCPU(profile, map, entry) {
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]))
  const parent = new Map(),
    stats = new Map()
  for (const node of profile.nodes) {
    for (const child of node.children ?? []) parent.set(child, node.id)
    const f = node.callFrame
    const loc =
      f.url.endsWith('/' + entry) && f.lineNumber >= 0
        ? map.findEntry(f.lineNumber, f.columnNumber)
        : null
    const source = loc?.originalSource?.replace(/^.*?\/(src|node_modules)\//, '$1/')
    const name = loc?.name || f.functionName || '(anonymous)'
    const key = source ? name + ' · ' + source + ':' + (loc.originalLine + 1) : name
    node.key = key
    if (!stats.has(key)) stats.set(key, { key, self: 0, total: 0, hits: 0 })
  }
  const stacks = new Map()
  let active = 0
  for (let i = 0; i < profile.samples.length; i++) {
    let id = profile.samples[i]
    const dt = profile.timeDeltas[i] / 1000
    const leaf = stats.get(nodes.get(id).key)
    if (['(idle)', '(program)', '(root)'].includes(leaf.key)) continue
    active += dt
    leaf.self += dt
    leaf.hits++
    const stack = []
    while (id) {
      const node = nodes.get(id)
      stack.push(node.key)
      id = parent.get(id)
    }
    for (const key of new Set(stack)) stats.get(key).total += dt
    const path = stack.reverse().join(' → ')
    stacks.set(path, (stacks.get(path) ?? 0) + dt)
  }
  return {
    active,
    hot: [...stats.values()].filter((s) => s.total).sort((a, b) => b.self - a.self),
    paths: [...stacks].sort((a, b) => b[1] - a[1]),
  }
}

async function diagnose(debug, targets, map, entry) {
  if (!debug) {
    await send('Profiler.enable')
    await send('Profiler.setSamplingInterval', { interval: 500 })
  }
  // Every text dataset runs twice — DOM body, then canvas — the phase-4
  // A/B. mixed stays DOM-only: the canvas region does not paint icon
  // and checkbox columns yet.
  const datasets = []
  for (const [name, size, width, pins] of [
    ['wide', [1000, 300], 200, 2],
    ['dense', [1000, 300], 72, 2],
    ['mixed', [1000, 300], 200, 2],
    ['normal', [1000, 50], 200, 2],
    ['wider', [1000, 500], 200, 2],
    ['million', [1000000, 300], 200, 2],
    ['frozen', [1000, 300], 72, 8],
    ['small', [100, 300], 200, 2],
  ]) {
    datasets.push([name, size, width, pins, 'dom'])
    if (name !== 'mixed') datasets.push([name + '-canvas', size, width, pins, 'canvas'])
  }
  for (const [name, size, width, pins, region] of datasets) {
    const base = name.replace(/-canvas$/, '')
    console.log(debug ? 'Counters' : 'CPU', name)
    await page.goto('http://localhost/' + '?set=' + name)
    await page.waitForFunction(() => !!window.fixture)
    await page.evaluate(prepare, { name, size, width, pins, region })
    await page.evaluate(async () => {
      window.bench.mount()
      await document.fonts.ready
      await window.bench.settle()
    })
    await mouse.move(2, 2)
    // The canvas body has no data-cell elements — the cell box comes
    // from the header (still DOM) for x and the row geometry for y.
    const cellBox = async (r, c) =>
      region === 'canvas'
        ? page.evaluate(
            ([r, c]) => {
              const header = document.querySelector('[data-col="' + c + '"]')
              const viewport = document.querySelector('.overflow-auto[tabindex="-1"]')
              if (!header || !viewport) return null
              const hb = header.getBoundingClientRect()
              const vb = viewport.getBoundingClientRect()
              return {
                x: hb.left,
                y: vb.top + r * 28 - viewport.scrollTop,
                width: hb.width,
                height: 28,
              }
            },
            [r, c],
          )
        : await cell(r, c).boundingBox()
    const clickCell = async (r, c) => {
      const b = await cellBox(r, c)
      await mouse.click(b.x + Math.min(20, b.width / 2), b.y + 14)
    }
    const box = await cellBox(1, 1)
    const origin = { x: box.x + 12, y: box.y + 10 }
    const hover = async (steps) => {
      for (let i = 0; i < steps; i++) await mouse.move(origin.x, origin.y + 28 * (i % 10))
    }
    await hover(4)
    await mouse.move(2, 2)
    await settle()
    async function inspect(label, action, verify) {
      if (!debug) await send('Profiler.start')
      await page.evaluate(
        async ({ label, targets }) => {
          const b = window.bench
          await b.start(label)
          Object.assign(b.capture, {
            calls: Object.fromEntries(targets.map((t) => [t, { count: 0, ms: 0 }])),
            updates: 0,
            components: {},
            changes: {},
            triggers: {},
            mutations: 0,
          })
          if (targets.length) {
            const capture = b.capture
            b.observer = new MutationObserver((records) => (capture.mutations += records.length))
            b.observer.observe(b.engine().viewport, {
              subtree: true,
              childList: true,
              attributes: true,
              characterData: true,
            })
          }
        },
        { label, targets },
      )
      await action()
      const data = await page.evaluate(async (label) => {
        const b = window.bench
        const { frames, cells, duration } = await b.stop(label)
        b.observer?.disconnect()
        return { frames, cells, duration, ...b.counts }
      }, label)
      const key = name + '-' + label
      if (!debug) {
        const { profile } = await send('Profiler.stop')
        const file = key + '.cpuprofile'
        writeFileSync(dir + '/' + file, JSON.stringify(profile))
        run.profiles[key] = {
          name,
          size,
          width,
          pins,
          label,
          file,
          ...data,
          ...summarizeCPU(profile, map, entry),
        }
      } else run.profiles[key].diagnostics = data
      if (errors.length || !(await page.evaluate(verify, { size, width, pins, label })))
        throw Error(key + ' failed ' + errors.join('; '))
    }
    await inspect(
      'hover',
      () => hover(20),
      () => window.bench.engine().hoveredRow() === 10,
    )
    await mouse.move(2, 2)
    for (const axis of ['vertical', 'horizontal']) {
      await reset()
      await inspect(
        axis,
        () =>
          page.evaluate(async (axis) => {
            const v = window.bench.engine().viewport
            for (let i = 0; i < 20; i++) {
              v.scrollBy(axis === 'horizontal' ? 350 : 0, axis === 'vertical' ? 280 : 0)
              await new Promise((r) => requestAnimationFrame(r))
            }
          }, axis),
        ({ label }) => {
          const v = window.bench.engine().viewport
          // The small set clamps both axes — the stop is content-bounded.
          return label === 'vertical'
            ? v.scrollTop === Math.min(5600, v.scrollHeight - v.clientHeight)
            : v.scrollLeft === Math.min(7000, v.scrollWidth - v.clientWidth)
        },
      )
    }
    await reset()
    if (base === 'dense' || base === 'wide') {
      await mouse.move(origin.x, origin.y)
      await inspect(
        'wheel',
        async () => {
          for (let i = 0; i < 100; i++) await mouse.wheel(0, i < 50 ? 112 : -84)
          await page.waitForFunction(() => window.bench.engine().viewport.scrollTop === 1400)
        },
        () => window.bench.engine().viewport.scrollTop === 1400,
      )
      await reset()
    }
    if (size[0] <= 1000) {
      if (region === 'canvas') await clickCell(1, 1)
      else await click(1, 1)
      await inspect(
        'edit',
        () => page.keyboard.type('relvia'),
        () => window.bench.engine().debugState.editDraft.endsWith('relvia'),
      )
      await key('Escape')
      if (base === 'wide') {
        await key('Escape')
        for (const rows of [2, 8, 16]) {
          await inspect(
            'select' + rows,
            () => drag(origin, { x: origin.x + 400, y: origin.y + (rows - 1) * 28 }),
            ({ label }) =>
              window.bench.engine().debugState.selectedCellsSize === Number(label.slice(6)) * 3,
          )
          await key('Escape')
          await key('Escape')
        }
        if (region === 'canvas') await clickCell(5, 1)
        else await click(5, 1)
        await key('Escape')
      }
      await inspect(
        'all',
        () => key('Control+a'),
        ({ size }) => window.bench.engine().debugState.selectedCellsSize === size[0] * size[1],
      )
    }
  }
  if (!debug) await send('Profiler.disable')
}

try {
  mkdirSync(dir, { recursive: true })
  console.log(dir)
  await send('Performance.enable')
  await page.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: bundle.html })
    const asset = bundle.assets.get(path)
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
  if (profiling) {
    run.profiles = {}
    run.config.mode = 'profile'
    mkdirSync(dir + '/assets', { recursive: true })
    writeFileSync(dir + '/' + bundle.entry, bundle.assets.get('/' + bundle.entry).code)
    writeFileSync(dir + '/' + bundle.entry + '.map', JSON.stringify(bundle.map.payload))
    await diagnose(false, [], bundle.map, bundle.entry)
    writeFileSync(dir + '/cpu.json', JSON.stringify(run))
    bundle = await bundleGrid(true)
    await diagnose(true, bundle.targets)
    writeFileSync(dir + '/profile.json', JSON.stringify(run))
    if (
      !run.profiles['wide-hover'].diagnostics.updates ||
      !Object.keys(run.profiles['wide-hover'].diagnostics.triggers).length
    )
      throw Error('Vue hooks not active')
    report(run)
  } else {
    // The quick run's A/B: text datasets twice, DOM body then canvas.
    const datasets = quick
      ? names.flatMap((name) => [
          [name, sets[name]],
          [name + '-canvas', sets[name], 'canvas'],
        ])
      : names.map((name) => [name, sets[name]])
    for (const [name, size, region] of datasets) {
      await page.evaluate(prepare, { name, size, region })
      await page.evaluate(async (steps) => {
        window.benchSteps = steps
        window.bench.mount()
        await document.fonts.ready
        await window.bench.settle()
      }, steps)
      for (let round = 1; round <= rounds; round++) {
        console.log(name, round)
        await page.evaluate(() => window.bench.dispose())
        await page.evaluate(prepare, { name, size, region })
        await exercise(name, round)
      }
      if (name !== datasets.at(-1)[0]) {
        await page.reload()
        await page.waitForFunction(() => !!window.fixture)
      }
    }
    writeFileSync(dir + '/results.json', JSON.stringify(run))
    report(run)
    const over = run.samples.filter((s) => s.overBudget)
    if (over.length) {
      console.error(
        'Over the ' +
          FRAME_BUDGET_MS +
          ' ms frame budget (p95): ' +
          over.map((s) => s.name + '/' + s.label + ' ' + s.p95.toFixed(1)).join(', '),
      )
      process.exitCode = 1
    }
  }
} finally {
  await browser.close()
}
