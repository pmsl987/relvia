import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = '.grid-bench'
const quantile = (values, p) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1]
const format = (n) => (Number.isFinite(n) ? n.toFixed(1) : '—')
const escape = (s) =>
  String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const labels = {
  mount: '首屏挂载',
  vertical: '纵向滚动',
  horizontal: '横向滚动',
  fast: '快速纵滚',
  last: '跳到末格',
  hover: '跨行悬停',
  click: '连续点击',
  keyboard: '方向键与翻页',
  edit: '输入与确认',
  cancel: '双击编辑并取消',
  select: '矩形拖选',
  multi: '追加选区',
  edgeSelect: '跨视口拖选',
  all: '全选',
  resize: '调整列宽',
  autofit: '自动列宽',
  reorder: '列换序',
  refresh: '刷新数据',
  checkbox: '切换布尔值',
  date: '打开日历',
  combo: '打开下拉框',
  sustain: '连续滚动',
  remount: '重复挂载',
}
const continuous = new Set(['vertical', 'horizontal', 'fast', 'hover', 'sustain'])
function summarize(run) {
  const groups = new Map()
  for (const sample of run.samples) {
    const key = sample.name + '/' + sample.label
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(sample)
  }
  const summary = new Map()
  for (const [key, group] of groups) {
    const { name, label } = group[0]
    const frames = group.flatMap((s) => s.frames),
      latency = group.flatMap((s) => s.latency)
    const median = (k) =>
      quantile(
        group.map((s) => s[k]),
        0.5,
      )
    const duration = median('duration'),
      p95 = quantile(frames, 0.95)
    const values = [
      duration,
      (1000 * frames.length) / frames.reduce((a, b) => a + b, 0),
      quantile(frames, 0.5),
      p95,
      quantile(frames, 0.99),
      Math.max(...frames),
      (100 * frames.filter((f) => f > 25).length) / frames.length,
      quantile(latency, 0.95),
      ...[
        'ScriptDuration',
        'RecalcStyleDuration',
        'LayoutDuration',
        'paint',
        'nodes',
        'cells',
        'heap',
        'gc',
        'gcMs',
      ].map(median),
    ]
    summary.set(key, {
      name,
      label,
      group,
      frames,
      values,
      score: continuous.has(label) ? p95 : duration,
    })
  }
  return summary
}

function chart(points, color) {
  const max = Math.max(...points, 1)
  const path = points
    .map((v, i) => [(i * 320) / Math.max(1, points.length - 1), 58 - (v * 54) / max].join(','))
    .join(' ')
  return (
    '<svg width="320" height="60" viewBox="0 0 320 60"><polyline stroke="' +
    color +
    '" fill="none" stroke-width="1.5" points="' +
    path +
    '"/></svg>'
  )
}
const load = (id) => {
  if (!/^[\dTZ.-]+$/.test(id) || id.includes('..')) throw Error('Use a run ID from ' + root)
  const run = JSON.parse(readFileSync(root + '/' + id + '/results.json', 'utf8'))
  if (run.id !== id) throw Error('Mismatched run ID')
  return run
}
function history(run) {
  return readdirSync(root)
    .filter((id) => id < run.id && existsSync(root + '/' + id + '/results.json'))
    .sort()
    .reverse()
    .map(load)
    .filter((old) => JSON.stringify(old.config) === JSON.stringify(run.config))
    .slice(0, 7)
    .reverse()
}
export function report(run, base, historyRuns = history(run)) {
  const data = summarize(run),
    before = base ? summarize(base) : null
  const trend = historyRuns.map(summarize)
  const rows = []
  let warnings = 0
  for (const [key, row] of data) {
    const { name, label, values, score, frames, group } = row
    const previous = before?.get(key)
    const prior = previous?.score
    const delta = prior ? 100 * (score / prior - 1) : null
    const warn = delta >= 15 && score - prior >= 2
    if (warn) warnings++
    const series = [...trend.map((m) => m.get(key)?.score).filter(Number.isFinite), score]
    const links = group
      .map((s) => '<a href="' + encodeURIComponent(s.file) + '">第 ' + s.round + ' 轮</a>')
      .join(' · ')
    const detail =
      '<details><summary>' +
      labels[label] +
      '</summary>各帧间隔（ms）' +
      chart(frames, '#128577') +
      '主指标历史（ms）' +
      chart(series, '#5267bb') +
      '每轮 JS 堆（MiB）' +
      chart(
        group.map((s) => s.heap),
        '#995210',
      ) +
      '轨迹 ' +
      links +
      '</details>'
    rows.push({
      warn,
      html:
        '<tr><td>' +
        escape(name) +
        '<small>' +
        run.config.sets[name].join(' × ') +
        '</small></td><td>' +
        detail +
        '</td><td>' +
        format(prior) +
        '</td><td>' +
        format(score) +
        '</td><td class="' +
        (warn ? 'warn' : '') +
        '">' +
        (prior ? (delta > 0 ? '+' : '') + format(delta) + '%' : '—') +
        '</td>' +
        values
          .map((v, i) => {
            const reference = previous ? '<small>' + format(previous.values[i]) + '</small>' : ''
            return '<td>' + format(v) + reference + '</td>'
          })
          .join('') +
        '</tr>',
    })
  }
  const c = run.config
  const headings = [
    '数据集',
    '场景与轨迹',
    '基线',
    '本次',
    '变化',
    '耗时',
    'FPS',
    'P50',
    'P95',
    'P99',
    '最大帧间隔',
    '长帧 %',
    '事件 P95',
    '脚本',
    '样式',
    '布局',
    '绘制',
    '节点',
    '单元格',
    '堆 MiB',
    'GC 次数',
    'GC 耗时',
  ]
  const html = `<!doctype html><html lang="zh"><meta charset="utf-8"><title>Grid 性能报告</title>
 <style>body{font:14px/1.6 system-ui;color:#162b37;margin:28px;background:#f4f7fa}h1{margin-bottom:4px}b,a{color:#086659}section{overflow:auto;max-height:74vh;background:white;border:1px solid #d1dde5;border-radius:10px}table{border-collapse:collapse;width:100%;white-space:nowrap;font-variant-numeric:tabular-nums}td,th{padding:9px 12px;text-align:right;border-bottom:1px solid #e5ebef}th{position:sticky;top:0;background:#17364a;color:white}td:first-child,td:nth-child(2){text-align:left;position:sticky;left:0;background:white}td:nth-child(2){left:116px}td:first-child{min-width:92px}th{z-index:2}summary{cursor:pointer;color:#086659}small,svg{display:block;color:#607684}.warn{background:#ffe0da;color:#911b10}tr:hover td{background:#e4f6ef}p{max-width:1100px}</style>
 <h1>Grid 性能报告 · ${c.mode === 'quick' ? '快速' : '完整'}测试</h1>
 <b>${data.size} 个场景组合 · 每组 ${c.rounds} 轮 · ${base ? warnings + ' 项需复核' : '本次未指定基线'}</b>
 <p>${escape(run.id)} · ${escape(run.revision.slice(0, 10))}${run.dirty ? '（含工作区改动）' : ''} · ${escape(c.cpu)} · ${escape(c.os)} · Edge ${escape(c.browser)} · ${c.width} × ${c.height} · DPR ${c.dpr} · production</p>
 <p>${base ? '基线 ' + escape(base.id) + '。各项指标下方的小字显示基线值。' : ''}滚动与悬停比较帧间隔 P95，其他操作比较整段耗时中位数。增加至少 15% 且至少 2 ms 的项目排在前面，仅提示复核。点击场景展开曲线和轨迹。<a href="results.json">原始数据</a></p>
 <section><table><thead><tr>${headings.map((h) => '<th>' + h + '</th>').join('')}</tr></thead><tbody>${rows
   .sort((a, b) => Number(b.warn) - Number(a.warn))
   .map((r) => r.html)
   .join('')}</tbody></table></section>
 <p>时间单位为 ms。帧指标汇总各轮动画回调间隔，超过 25 ms 计为长帧。事件延迟从事件时间戳到下一次动画回调，不包含显示器呈现。短操作的帧数少，应优先看总耗时。总耗时含自动化开销与末尾两帧等待。脚本、样式、布局、绘制和 GC 为每轮累计值的中位数，部分区间重叠。堆内存是操作后的页面采样值。</p>
 <p>历史顺序由旧到新。各图纵轴按当前数据自动缩放。仅对照相同配置。百万行按需生成，测试不包含数据库及网络。</p></html>`
  const path = resolve(root, run.id, base ? 'compare-' + base.id + '.html' : 'report.html')
  writeFileSync(path, html)
  console.log(path)
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ids = (existsSync(root) ? readdirSync(root) : [])
    .filter((id) => existsSync(root + '/' + id + '/results.json'))
    .sort()
  const [baseline, current] = process.argv.slice(2)
  if (!current && !ids.length) throw Error('Run bench:grid or bench:grid:quick first')
  const run = load(current ?? ids.at(-1)),
    past = history(run)
  const base = baseline ? load(baseline) : past.at(-1)
  if (!base || base.id === run.id || JSON.stringify(base.config) !== JSON.stringify(run.config))
    throw Error('Two different runs with matching settings are required')
  report(run, base, past)
}
