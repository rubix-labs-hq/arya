// The Layout menu closes when keyboard focus leaves it, so it never stays open behind focus.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(fileURLToPath(new URL('../package.json', import.meta.url)))
const { h } = require('preact'), htm = require('htm')
const source = fs.readFileSync(new URL('../web/ui/layout.js', import.meta.url), 'utf8').replace(/^import .*$/gm, '').replace(/^export /gm, '')

function menu(open) {
  const writes = []
  const localStorage = { getItem: () => null, setItem() {} }
  const useState = value => typeof value === 'boolean' ? [open, next => writes.push(next)] : [value, () => {}]
  const { LayoutMenu } = new Function('deps', `const { h,htm,useEffect,useReducer,useRef,useState,localStorage,requestAnimationFrame,cancelAnimationFrame }=deps;${source}\nreturn {LayoutMenu}`)({
    h, htm, useEffect() {}, useReducer: () => [0, () => {}], useRef: value => ({ current: value }), useState, localStorage, requestAnimationFrame: () => 1, cancelAnimationFrame() {},
  })
  const wrap = LayoutMenu()
  const inside = { id: 'inside' }, outside = { id: 'outside' }
  const leave = relatedTarget => wrap.props.onFocusOut({ relatedTarget, currentTarget: { contains: node => node === inside } })
  return { wrap, writes, inside, outside, leave }
}

test('Tab or Shift+Tab out of the open Layout menu closes it without pulling focus back', () => {
  const m = menu(true)
  assert.equal(m.wrap.props.class, 'workspace-layout-menu')
  m.leave(m.outside)
  assert.deepEqual(m.writes, [false])
})

test('moving focus between controls inside the Layout menu keeps it open', () => {
  const m = menu(true)
  m.leave(m.inside)
  assert.deepEqual(m.writes, [])
})

test('losing focus to nothing, such as switching windows, keeps the Layout menu open', () => {
  const m = menu(true)
  m.leave(null)
  assert.deepEqual(m.writes, [])
})

test('a closed Layout menu ignores focus leaving', () => {
  const m = menu(false)
  m.leave(m.outside)
  assert.deepEqual(m.writes, [])
})
