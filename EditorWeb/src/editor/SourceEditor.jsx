import { transactionEndings } from './sourceHistory.js'
import React, { useEffect, useLayoutEffect, useRef } from 'react'
import { Compartment, EditorState, StateEffect, StateField, Transaction } from '@codemirror/state'
import {
  Decoration,
  EditorView,
  keymap,
  highlightSpecialChars,
  drawSelection,
} from '@codemirror/view'
import { defaultKeymap, indentWithTab } from '@codemirror/commands'
import { registerSourceView } from '../search/searchPresentation.js'
import { runtime } from '../bridge/engineBridge.js'
import { codeLanguage } from './codeLanguage.js'

const searchEffect = StateEffect.define()
const searchMarks = StateField.define({
  create: () => Decoration.none,
  update(value, transaction) {
    value = value.map(transaction.changes)
    for (const effect of transaction.effects) {
      if (effect.is(searchEffect)) {
        value = Decoration.set(
          effect.value.ranges.map((range) =>
            Decoration.mark({
              class:
                effect.value.active?.from === range.from
                  ? 'source-search-current'
                  : 'source-search-match',
            }).range(range.from, range.to),
          ),
          true,
        )
      }
    }
    return value
  },
  provide: (field) => EditorView.decorations.from(field),
})

// One persistent source view; mode, controlled content and highlights reconfigure
// the view without constructing a new editor or a competing undo history.
export function SourceEditor({
  value,
  onChange,
  readOnly,
  nodeKey,
  label = '代码内容',
  inline = false,
  fullDocument = false,
  language = '',
}) {
  const element = useRef(null)
  const view = useRef(null)
  const onChangeRef = useRef(onChange)
  const syncing = useRef(false)
  const editable = useRef(new Compartment())
  const syntax = useRef(new Compartment())
  onChangeRef.current = onChange
  useLayoutEffect(() => {
    const instance = new EditorView({
      parent: element.current,
      state: EditorState.create({
        doc: value,
        extensions: [
          editable.current.of([
            EditorState.readOnly.of(readOnly),
            EditorView.editable.of(!readOnly),
          ]),
          EditorView.contentAttributes.of({ 'aria-label': label, spellcheck: 'false' }),
          keymap.of([indentWithTab, ...defaultKeymap]),
          highlightSpecialChars(),
          drawSelection(),
          EditorView.lineWrapping,
          searchMarks,
          syntax.current.of([]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !syncing.current) {
              runtime.historyTarget = runtime.editor
              const text = update.state.doc.toString()
              if (fullDocument) {
                const replacement = update.transactions.some((tr) =>
                  tr.isUserEvent('input.replace'),
                )
                onChangeRef.current(
                  text,
                  true,
                  replacement,
                  transactionEndings(runtime.lineEndings, update),
                )
              } else onChangeRef.current(text)
            }
          }),
          EditorView.domEventHandlers({
            keydown(event) {
              if (event.metaKey && event.key.toLowerCase() === 'z') {
                event.preventDefault()
                if (event.shiftKey) window.MyEditor.redo()
                else window.MyEditor.undo()
                return true
              }
              return false
            },
          }),
        ],
      }),
    })
    view.current = instance
    const unregister = registerSourceView(nodeKey, {
      highlight(ranges, active) {
        const valid = ranges.filter(
          (range) => range.from >= 0 && range.to <= instance.state.doc.length,
        )
        instance.dispatch({ effects: searchEffect.of({ ranges: valid, active }) })
      },
      replace(expected, matches, insert) {
        if (instance.state.readOnly || instance.state.doc.toString() !== expected) return false
        instance.dispatch({
          changes: matches.map(({ from, to }) => ({ from, to, insert })),
          annotations: Transaction.userEvent.of('input.replace'),
        })
        return true
      },
      topOffset() {
        return instance.lineBlockAtHeight(Math.max(0, 100 - instance.documentTop)).from
      },
      focusAtViewport() {
        const position = instance.lineBlockAtHeight(Math.max(0, 80 - instance.documentTop)).from
        instance.dispatch({
          selection: { anchor: position },
          annotations: Transaction.addToHistory.of(false),
        })
        instance.contentDOM.focus({ preventScroll: true })
      },
      navigate(offset) {
        const anchor = Math.max(0, Math.min(offset, instance.state.doc.length))
        instance.dispatch({
          selection: { anchor },
          effects: EditorView.scrollIntoView(anchor, { y: 'start' }),
          annotations: Transaction.addToHistory.of(false),
        })
        instance.focus()
      },
      reveal(match) {
        if (match.to <= instance.state.doc.length)
          instance.dispatch({ effects: EditorView.scrollIntoView(match.from, { y: 'center' }) })
        instance.dom.scrollIntoView({ block: 'center', behavior: 'auto' })
      },
    })
    return () => {
      unregister()
      instance.destroy()
      view.current = null
    }
  }, [nodeKey, fullDocument])
  useEffect(() => {
    const instance = view.current
    if (!instance) return
    let current = true
    instance.dispatch({ effects: syntax.current.reconfigure([]) })
    const loading = fullDocument
      ? import('./markdownSyntax.js').then((module) => module.markdownSourceExtensions)
      : codeLanguage(language)
    loading
      ?.then((extension) => {
        if (current) instance.dispatch({ effects: syntax.current.reconfigure(extension) })
      })
      .catch(() => {
        /* Keep the original code readable when a bundled grammar fails. */
      })
    return () => {
      current = false
    }
  }, [language, nodeKey, fullDocument])
  useLayoutEffect(() => {
    const instance = view.current
    if (!instance || instance.state.doc.toString() === value) return
    syncing.current = true
    instance.dispatch({
      changes: { from: 0, to: instance.state.doc.length, insert: value },
      annotations: Transaction.addToHistory.of(false),
    })
    syncing.current = false
  }, [value])
  useEffect(() => {
    view.current?.dispatch({
      effects: editable.current.reconfigure([
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
      ]),
    })
  }, [readOnly])
  return (
    <div
      ref={element}
      className={`source-editor${inline ? ' source-inline' : ''}${fullDocument ? ' source-document' : ''}`}
      data-source-key={nodeKey}
    />
  )
}
