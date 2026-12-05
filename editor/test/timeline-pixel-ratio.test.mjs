// The timeline canvas follows the display's pixel density. Moving the window between a
// Retina and a standard display changes devicePixelRatio without resizing the timeline,
// and the canvas must be resized and redrawn at the new density, not drawn at half or
// double size into a stale backing store.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { h } from 'preact'
import htm from 'htm'
import * as core from '../core/project.js'

const source = fs.readFileSync(new URL('../web/ui/timeline.js', import.meta.url), 'utf8')
const body = source.replace(/^import .*$/gm, '').replace(/^export function /gm, 'function ').replace(/^export \{.*\}\s*$/gm, '')
// devicePixelRatio is a mutable binding here so a test can move the "window" to another display.
const factory = new Function('deps', 'matchMedia', `const {h,htm,useEffect,useLayoutEffect,useRef,useState,applyOps,clipEnd,duration,hasAudio,snapToFrame,timecode,MARKER_COLORS,addRef,api,edit,onTime,set,store,subscribe,time,toast,useStore,useTime,viewProject,openMenu,player,registry,ResizeObserver,requestAnimationFrame}=deps;let devicePixelRatio=deps.devicePixelRatio;${body};return {Timeline,fitCanvas,watchPixelRatio,setRatio:value=>{devicePixelRatio=value}}`)

const flatten = values => Array.isArray(values) ? values.flatMap(flatten) : values == null || values === false ? [] : [values]
const nodes = node => {
  if (!node || typeof node !== 'object') return []
  if (typeof node.type === 'function') return nodes(node.type(node.props))
  return [node, ...flatten(node.props?.children).flatMap(nodes)]
}

// matchMedia that answers one resolution at a time, the way a browser does.
function media() {
  const queries = []
  const match = query => {
    const listeners = new Set()
    const entry = { query, listeners, matches: false, addEventListener(type, fn) { assert.equal(type, 'change'); listeners.add(fn) }, removeEventListener(type, fn) { assert.equal(type, 'change'); listeners.delete(fn) } }
    queries.push(entry)
    return entry
  }
  const live = () => queries.filter(q => q.listeners.size)
  const change = () => { for (const q of live()) for (const fn of [...q.listeners]) fn() }
  return { match, queries, live, change }
}

function canvas() {
  const sets = []
  let width = 300, height = 150
  const transforms = []
  const ctx = new Proxy({ measureText: value => ({ width: String(value).length * 6 }), setTransform: (...args) => transforms.push(args) }, { get(target, key) { return target[key] ?? (() => {}) }, set(target, key, value) { target[key] = value; return true } })
  return {
    sets, transforms, style: {}, getContext: () => ctx,
    get width() { return width }, set width(v) { sets.push(['width', v]); width = v },
    get height() { return height }, set height(v) { sets.push(['height', v]); height = v },
  }
}

test('fitCanvas resizes a stale backing store and leaves a matching one alone', () => {
  const { fitCanvas } = factory({ ...core, h, htm, devicePixelRatio: 1 }, null)
  const c = canvas()
  assert.equal(fitCanvas(c, 600, 200, 2), true)
  assert.deepEqual([c.width, c.height, c.style.width, c.style.height], [1200, 400, '600px', '200px'])
  c.sets.length = 0
  // Setting width clears a canvas, so a draw at the same size and density must not touch it.
  assert.equal(fitCanvas(c, 600, 200, 2), false)
  assert.deepEqual(c.sets, [])
  // Same box, new density: the backing store follows.
  assert.equal(fitCanvas(c, 600, 200, 1), true)
  assert.deepEqual([c.width, c.height, c.style.width], [600, 200, '600px'])
})

test('watchPixelRatio re-arms for each new density and stops on cleanup', () => {
  const m = media()
  let ratio = 2, calls = 0
  const { watchPixelRatio } = factory({ ...core, h, htm, devicePixelRatio: 1 }, null)
  const stop = watchPixelRatio(() => calls++, m.match, () => ratio)
  assert.deepEqual(m.live().map(q => q.query), ['(resolution: 2dppx)'])
  ratio = 1; m.change()
  assert.equal(calls, 1)
  assert.deepEqual(m.live().map(q => q.query), ['(resolution: 1dppx)'], 'the old query is released and the new one armed')
  ratio = 2; m.change()
  assert.equal(calls, 2, 'a second move between displays is noticed too')
  stop()
  assert.deepEqual(m.live(), [])
})

test('the actual Timeline redraws at the new density when the window moves to another display', () => {
  const project = core.newProject('Display move')
  const store = { project, trackHeight: {}, selection: [], selTrack: null, tool: 'select', scroll: 0, zoom: 100, refs: [], highlight: new Map() }
  const effects = [], frames = [], m = media()
  let resize
  const deps = {
    ...core, h, htm, store, useStore: () => store, viewProject: () => project, useTime: () => 0, time: { t: 0 },
    useRef: value => ({ current: value }), useState: value => [value, () => {}], useEffect: fn => effects.push(fn), useLayoutEffect: () => {},
    subscribe: () => () => {}, onTime: () => () => {}, set: () => {}, edit: () => {}, api: () => assert.fail('No backend call expected'), addRef: () => {}, toast: () => {}, openMenu: () => {},
    player: {}, registry: { clipMenus: [] }, devicePixelRatio: 2,
    ResizeObserver: class { constructor(fn) { resize = fn } observe() {} disconnect() {} },
    requestAnimationFrame: fn => { frames.push(fn); return frames.length },
  }
  const module = factory(deps, query => query === '(pointer: coarse)' ? { matches: false, addEventListener() {}, removeEventListener() {} } : m.match(query))
  const c = canvas()
  const rendered = nodes(module.Timeline())
  rendered.find(node => node.type === 'canvas').ref.current = c
  rendered.find(node => node.props?.class === 'tl-canvas').ref.current = { clientWidth: 600, clientHeight: 200 }
  const flush = () => frames.splice(0).forEach(fn => fn())
  const cleanup = effects[0]()
  resize(); flush()
  assert.deepEqual([c.width, c.height], [1200, 400], 'Retina: two backing pixels per CSS pixel')
  assert.deepEqual(c.transforms.at(-1), [2, 0, 0, 2, 0, 0])

  // Drag the window to a standard display. The box keeps its CSS size, so no resize fires.
  module.setRatio(1); m.change(); flush()
  assert.deepEqual([c.width, c.height], [600, 200], 'the backing store matches the new density')
  assert.deepEqual(c.transforms.at(-1), [1, 0, 0, 1, 0, 0], 'drawing uses the same density as the backing store')

  // And back again.
  module.setRatio(2); m.change(); flush()
  assert.deepEqual([c.width, c.height], [1200, 400])
  assert.deepEqual(c.transforms.at(-1), [2, 0, 0, 2, 0, 0])

  cleanup()
  assert.deepEqual(m.live(), [], 'unmounting removes the density listener')
})
