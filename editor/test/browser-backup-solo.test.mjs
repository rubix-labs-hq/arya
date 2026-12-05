// A soloed Motion layer must not block the browser project backup. Solo writes `solo` on the
// layer and `soloHidden` on the tracks it hides; un-solo needs both to unhide exactly those tracks.
import assert from 'node:assert/strict'
import { File } from 'node:buffer'
import { registerHooks } from 'node:module'
import test from 'node:test'

// web/ui/motion imports '/core/project.js' as the browser does (see motion.test.mjs).
const editor = new URL('../', import.meta.url)
registerHooks({ resolve: (spec, ctx, next) => next(spec.startsWith('/core/') ? new URL(`.${spec}`, editor).href : spec, ctx) })

const core = await import('../core/project.js')
const { soloOps } = await import('../web/ui/motion/ops.js')
const { admitBackupProject } = await import('../web/browser-local/project-admission.js')
const { readBackup, writeBackup } = await import('../web/browser-local/backup.js')

globalThis.File ??= File
const run = (p, ops) => core.applyOps(p, ops).project
const clips = scope => scope.tracks.flatMap(track => track.clips)
const compView = (p, k) => ({ ...p, tracks: p.comps[k].tracks, width: p.comps[k].width, height: p.comps[k].height, fps: p.comps[k].fps, compId: k })

function soloedTimeline() {
  let p = core.migrate(core.newProject('Solo timeline'))
  p = run(p, [{ op: 'add_title', text: 'Kept', dur: 2, track: 'V1' }, { op: 'add_title', text: 'Hidden', dur: 2, track: 'V2' }])
  return run(p, soloOps(p, clips(p).find(clip => clip.title.text === 'Kept').id))
}

function soloedComposition() {
  let p = core.migrate(core.newProject('Solo composition'))
  p = run(p, [{ op: 'add_comp', name: 'Logo' }])
  p = run(p, [{ op: 'add_shape', comp: 'k1', track: 'V1' }, { op: 'add_shape', comp: 'k1', track: 'V2' }, { op: 'comp_clip', target: 'k1', at: 0 }])
  return run(p, soloOps(compView(p, 'k1'), clips(p.comps.k1)[0].id))
}

// The same steps as the hosted editor's Download backup: writeBackup over the saved record.
function backend(project) {
  const record = { id: 'project-1', version: 2, project, updated: 0, past: [], future: [], deliveries: [] }
  return {
    record, files: new Map(), uuid: () => '00000000-0000-0000-0000-000000000001',
    context: () => ({ id: record.id, generation: 1 }), assert() {}, file() { throw new Error('no media') },
    storage: {
      async temporaryWriter() {
        const parts = []; let closed = false
        return {
          async write(bytes, position) { parts.push({ bytes: bytes.slice(), position }) },
          async close() { closed = true },
          async file() {
            if (!closed) throw new Error('not closed')
            const size = parts.reduce((end, part) => Math.max(end, part.position + part.bytes.length), 0), bytes = new Uint8Array(size)
            for (const part of parts) bytes.set(part.bytes, part.position)
            return new File([bytes], 'backup.arya')
          },
          async abort() {}, async dispose() {},
        }
      },
    },
  }
}

for (const [scope, make, flags] of [
  ['timeline', soloedTimeline, p => [clips(p).find(clip => clip.solo)?.solo, p.tracks.find(track => track.soloHidden)?.soloHidden]],
  ['composition', soloedComposition, p => [clips(p.comps.k1).find(clip => clip.solo)?.solo, p.comps.k1.tracks.find(track => track.soloHidden)?.soloHidden]],
]) {
  test(`backup admission accepts a soloed Motion layer on the ${scope} and leaves its solo state intact`, () => {
    const p = make(), before = structuredClone(p)
    assert.deepEqual(flags(p), [true, true], 'solo marks the layer and the track it hides')
    assert.doesNotThrow(() => admitBackupProject(p, []))
    assert.deepEqual(p, before)
  })

  test(`download and reopen of a backup keep the ${scope} solo so un-solo restores hidden tracks`, async () => {
    const backup = await writeBackup(backend(make()), new AbortController().signal)
    const reopened = await readBackup(backup.file)
    assert.deepEqual(flags(reopened.project), [true, true])
  })
}

for (const [name, mutate] of [
  ['non-boolean track soloHidden', p => { p.tracks[1].soloHidden = 'yes' }],
  ['non-boolean layer solo', p => { p.tracks[0].clips[0].solo = 1 }],
]) test(`backup admission still rejects a ${name}`, () => {
  const p = soloedTimeline()
  mutate(p)
  assert.throws(() => admitBackupProject(p, []), /Backup project: invalid/)
})
