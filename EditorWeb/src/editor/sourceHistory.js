// Keep reversible text edits across changes of representation. Store only the
// changed span, so editing a paragraph doesn't retain a copy of a long document.
export class SourceHistory {
  undo = []
  redo = []
  lastInput = 0

  record(before, after, typing = false, oldEndings = null, newEndings = null) {
    if (before === after && oldEndings === newEndings) return
    const now = Date.now()
    if (typing && now - this.lastInput < 750 && this.undo.length) {
      const previous = this.undo.pop()
      before = applyEdit(before, previous, false)
      oldEndings = previous.oldEndings
    }
    this.lastInput = typing ? now : 0
    this.redo.length = 0
    if (before === after && oldEndings === newEndings) return
    this.undo.push({ ...textEdit(before, after), oldEndings, newEndings })
  }

  step(source, forward, restoreEndings) {
    this.lastInput = 0
    const from = forward ? this.redo : this.undo
    const to = forward ? this.undo : this.redo
    if (!from.length) return source
    const edit = from.pop()
    to.push(edit)
    restoreEndings?.(forward ? edit.newEndings : edit.oldEndings)
    return applyEdit(source, edit, forward)
  }
}

function applyEdit(source, edit, forward) {
  const removed = forward ? edit.removed : edit.inserted
  const inserted = forward ? edit.inserted : edit.removed
  return source.slice(0, edit.start) + inserted + source.slice(edit.start + removed.length)
}

function textEdit(before, after) {
  let start = 0
  const common = Math.min(before.length, after.length)
  while (start < common && before.charCodeAt(start) === after.charCodeAt(start)) start++
  let suffix = 0
  while (
    suffix < common - start &&
    before.charCodeAt(before.length - suffix - 1) === after.charCodeAt(after.length - suffix - 1)
  )
    suffix++
  return {
    start,
    removed: before.slice(start, before.length - suffix),
    inserted: after.slice(start, after.length - suffix),
  }
}

// A per-newline mask exists only for documents opened with mixed LF / CRLF.
// A CodeMirror transaction identifies exactly which identical line was removed.
function replaceBreaks(mask, from, to, count) {
  const keep = Math.min(to - from, count)
  const nearby = mask[to] ?? mask[from - 1] ?? mask[from] ?? '0'
  return mask.slice(from, from + keep) + nearby.repeat(count - keep)
}

export function transactionEndings(mask, update) {
  if (mask == null) return null
  let result = '',
    last = 0
  update.changes.iterChanges((from, to, _newFrom, _newTo, inserted) => {
    const start = update.startState.doc.lineAt(from).number - 1
    const end = update.startState.doc.lineAt(to).number - 1
    result += mask.slice(last, start) + replaceBreaks(mask, start, end, inserted.lines - 1)
    last = end
  })
  return result + mask.slice(last)
}

export function exportedEndings(mask, before, after) {
  if (mask == null || before === after) return mask
  const edit = textEdit(before, after)
  const lineCount = (text) => text.split('\n').length - 1
  const from = lineCount(before.slice(0, edit.start))
  const end = from + lineCount(edit.removed)
  return (
    mask.slice(0, from) + replaceBreaks(mask, from, end, lineCount(edit.inserted)) + mask.slice(end)
  )
}
