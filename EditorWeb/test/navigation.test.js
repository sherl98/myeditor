import assert from 'node:assert/strict'
import test from 'node:test'
import { runtime } from '../src/bridge/engineBridge.js'
import { registerSourceView } from '../src/search/searchPresentation.js'

test('fallback heading navigation uses the CodeMirror adapter, not a textarea API', async () => {
  globalThis.window = { addEventListener() {} }
  globalThis.document = { querySelector: () => ({ tagName: 'DIV' }) }
  const { navigate } = await import('../src/editor/scrolling.js')
  let selected
  const unregister = registerSourceView('fallback', {
    highlight() {},
    navigate(offset) {
      selected = offset
    },
  })
  try {
    Object.assign(runtime, {
      fallback: true,
      source: '# A\n\n## B',
      outline: [{ id: 'b', offset: 5 }],
    })
    navigate('b')
    assert.equal(selected, 5)
    assert.equal(runtime.source, '# A\n\n## B')
  } finally {
    unregister()
  }
})

test('heading links disambiguate duplicates, retain Unicode and avoid existing suffixes', async () => {
  const { headingSlugs } = await import('../src/editor/scrolling.js')
  assert.deepEqual(
    headingSlugs(
      ['Get Started!', '章节 一', 'Get Started!', 'Get Started-1', 'Get Started!'].map((title) => ({
        title,
      })),
    ),
    ['get-started', '章节-一', 'get-started-1', 'get-started-1-1', 'get-started-2'],
  )
})

test('document history crosses rendered edits and source replacements without changing untouched bytes', async () => {
  const { SourceHistory } = await import('../src/editor/sourceHistory.js')
  const history = new SourceHistory()
  const original = '# 标题\n\n正文👩🏽‍💻\n\n[id]: url\n'
  const rich = original.replace('正文', '正文A')
  const source = rich.replace('👩🏽‍💻', 'B').trimEnd()
  history.record(original, rich)
  history.record(rich, source)
  assert.equal(history.step(source, false), rich)
  assert.equal(history.step(rich, false), original)
  assert.equal(history.step(original, true), rich)
  assert.equal(history.step(rich, true), source)
})

test('deleting identical lines uses their transaction positions to preserve each terminator', async () => {
  const { EditorState } = await import('@codemirror/state')
  const { transactionEndings, SourceHistory } = await import('../src/editor/sourceHistory.js')
  const original = '同\n同\n尾\n'
  for (const [from, expected] of [
    [0, '01'],
    [2, '11'],
  ]) {
    const state = EditorState.create({ doc: original })
    const transaction = state.update({ changes: { from, to: from + 2 } })
    const mask = transactionEndings('101', { changes: transaction.changes, startState: state })
    assert.equal(mask, expected)
    const history = new SourceHistory()
    const after = transaction.newDoc.toString()
    history.record(original, after, false, '101', mask)
    assert.equal(
      history.step(after, false, (endings) => assert.equal(endings, '101')),
      original,
    )
    assert.equal(
      history.step(original, true, (endings) => assert.equal(endings, expected)),
      after,
    )
  }
})
