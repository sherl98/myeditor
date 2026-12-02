import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import {
  MDXEditor,
  headingsPlugin,
  listsPlugin,
  quotePlugin,
  thematicBreakPlugin,
  markdownShortcutPlugin,
  linkPlugin,
  linkDialogPlugin,
  imagePlugin,
  tablePlugin,
  codeBlockPlugin,
  NESTED_EDITOR_UPDATED_COMMAND,
} from '@mdxeditor/editor'
import {
  UNDO_COMMAND,
  REDO_COMMAND,
  CLEAR_HISTORY_COMMAND,
  $getRoot,
  $createParagraphNode,
  $createTextNode,
  $isTextNode,
} from 'lexical'
import '@mdxeditor/editor/style.css'
import { extractOutline } from './markdown/markdown.js'
import { rawMarkdownPlugin } from './markdown/rawMarkdown.jsx'
import { engineBridgePlugin, runtime, post, postHistory } from './bridge/engineBridge.js'
import {
  addWheelDelta,
  cancelWheel,
  navigate,
  refreshHeadingElements,
  captureReadingPosition,
  focusReadingPosition,
  resetNavigation,
  navigateFragment,
  navigateHistory,
} from './editor/scrolling.js'
import { codeBlockDescriptor } from './diagram/DiagramBlock.jsx'
import { SourceHistory, exportedEndings } from './editor/sourceHistory.js'
import { sourceViews } from './search/searchPresentation.js'
import { SourceEditor } from './editor/SourceEditor.jsx'
import { PageScrollbar } from './editor/PageScrollbar.jsx'
import {
  search,
  replace,
  clearSearch,
  resetSearch,
  refreshSearch,
  inspectSearch,
} from './search/search.js'
import { applyEditorFonts } from './styles/fontStyles.js'
import { markLatinParagraphs } from './styles/scriptDirection.js'
import {
  abandonImport,
  importDocument,
  beginTracking,
  exportDocument,
  scheduleExport,
  stopTracking,
  inspectSync,
} from './editor/documentSync.js'
import {
  configureImages,
  previewImage,
  subscribeImages,
  imageVersion,
} from './markdown/readingImages.js'
import { installReadingInteractions } from './markdown/readingInteractions.js'
import './styles/styles.css'
import './styles/reading.css'

const plugins = [
  headingsPlugin({ allowedHeadingLevels: [1, 2, 3, 4, 5, 6] }),
  listsPlugin(),
  quotePlugin(),
  thematicBreakPlugin(),
  linkPlugin(),
  linkDialogPlugin(),
  tablePlugin(),
  codeBlockPlugin({
    defaultCodeBlockLanguage: '',
    codeBlockEditorDescriptors: [codeBlockDescriptor],
  }),
  markdownShortcutPlugin(),
  rawMarkdownPlugin(),
  engineBridgePlugin(),
]
const markdownOutput = {
  bullet: '-',
  emphasis: '*',
  strong: '*',
  fences: true,
  listItemIndent: 'one',
}
const nextFrame = () =>
  new Promise((resolve) => {
    const fallback = setTimeout(resolve, 32)
    requestAnimationFrame(() => {
      clearTimeout(fallback)
      resolve()
    })
  })
let mountCount = 0
let appliedLayoutKey
let layoutGeneration = 0
const compositionWaiters = new Set()
function finishCompositionWaits() {
  for (const resolve of compositionWaiters) resolve()
  compositionWaiters.clear()
}

function applyOutline(headings, force = false) {
  if (force || JSON.stringify(headings) !== JSON.stringify(runtime.outline)) {
    runtime.outline = headings
    post('outline', { headings })
  }
  requestAnimationFrame(refreshHeadingElements)
}

// Whole-document outline, used only by the fallback source view.
let outlineTimer, outlineDeadline
function cancelOutline() {
  clearTimeout(outlineTimer)
  clearTimeout(outlineDeadline)
  outlineDeadline = undefined
}
function updateFallbackOutline() {
  cancelOutline()
  try {
    applyOutline(extractOutline(runtime.source, runtime.outline))
  } catch {
    // Keep navigation until the incomplete construct becomes parseable.
  }
}
function scheduleFallbackOutline() {
  clearTimeout(outlineTimer)
  outlineTimer = setTimeout(updateFallbackOutline, 160)
  outlineDeadline ??= setTimeout(updateFallbackOutline, 1000)
}

// Native learns about input immediately, but receives the Markdown only when
// the editor is idle, on flush, or at most once per second while typing.
let pendingPosted = false
function markPending() {
  if (pendingPosted || !runtime.loaded) return
  pendingPosted = true
  post('pending')
}
function publish(changed) {
  pendingPosted = false
  if (changed)
    post('change', {
      source: runtime.source,
      sequence: runtime.sequence,
      composing: runtime.composing,
      lineEndings: runtime.lineEndings,
      sourceEdited: runtime.sourceEdited,
    })
  else post('settled', { sequence: runtime.sequence })
}
let sourceHistory = new SourceHistory()
let sourceNeedsImport = false
let renderImport = null
let nativeHistoryDirection = null

function updateSourceHistory() {
  runtime.canUndo = sourceHistory.undo.length > 0
  runtime.canRedo = sourceHistory.redo.length > 0
  postHistory()
}

function commitRichInput() {
  if (runtime.cellDirty && runtime.activeEditor !== runtime.editor) {
    runtime.activeEditor?.dispatchCommand(NESTED_EDITOR_UPDATED_COMMAND, undefined)
    runtime.cellDirty = false
  }
  runtime.activeEditor?.read(() => {})
  if (runtime.editor !== runtime.activeEditor) runtime.editor?.read(() => {})
}

let syncTiming = null
// Validation builds keep every export's timing for the performance checks.
const syncLog = []
function syncDocument({ notify = true } = {}) {
  if (
    !runtime.loaded ||
    runtime.fallback ||
    runtime.composing ||
    runtime.programmatic ||
    (runtime.showsSource && sourceNeedsImport)
  )
    return
  const started = performance.now()
  const { text, outline } = exportDocument(runtime.outline)
  const exported = performance.now()
  applyOutline(outline)
  const changed = text !== runtime.source
  if (changed) {
    let endings = exportedEndings(runtime.lineEndings, runtime.source, text)
    if (nativeHistoryDirection !== null) {
      let previousEndings = runtime.lineEndings
      const previous = sourceHistory.step(runtime.source, nativeHistoryDirection, (value) => {
        previousEndings = value
      })
      if (previous === text) endings = previousEndings
      else sourceHistory.record(previous, text, false, previousEndings, endings)
    } else sourceHistory.record(runtime.source, text, false, runtime.lineEndings, endings)
    runtime.lineEndings = endings
    runtime.source = text
    if (runtime.sourceEdited) updateSourceHistory()
    else if (runtime.historyTarget === runtime.editor) {
      runtime.canUndo = runtime.history.undoStack.length > 0
      runtime.canRedo = runtime.history.redoStack.length > 0
      postHistory()
    }
    runtime.sequence++
    if (runtime.showsSource) runtime.updateSourcePreview?.(text)
    refreshSearch()
  }
  const applied = performance.now()
  if (notify) publish(changed)
  else pendingPosted = false
  syncTiming = {
    at: +started.toFixed(1),
    changed,
    export: +(exported - started).toFixed(1),
    apply: +(applied - exported).toFixed(1),
    post: +(performance.now() - applied).toFixed(1),
  }
  if (runtime.validation) {
    syncLog.push(syncTiming)
    // How long until the page can paint again after this export.
    const entry = syncTiming
    requestAnimationFrame(() => (entry.nextFrame = +(performance.now() - started).toFixed(1)))
    setTimeout(() => (entry.nextTask = +(performance.now() - started).toFixed(1)), 0)
  }
}
runtime.onDocumentDirty = () => {
  if (
    !runtime.loaded ||
    runtime.programmatic ||
    runtime.fallback ||
    (runtime.showsSource && sourceNeedsImport)
  )
    return
  markPending()
  refreshSearch()
  scheduleExport(() => syncDocument())
}
// Fallback source view edits replace the whole text.
function changed(source) {
  if (!runtime.loaded) return
  runtime.source = source
  runtime.sequence++
  publish(true)
  scheduleFallbackOutline()
  refreshSearch()
}

function App() {
  const editorRef = useRef(null)
  const [readOnly, setReadOnly] = useState(true)
  const imageGeneration = useSyncExternalStore(subscribeImages, imageVersion)
  const pluginsWithImages = useMemo(
    () => [
      ...plugins,
      imagePlugin({ imagePreviewHandler: async (source) => previewImage(source) }),
    ],
    [imageGeneration],
  )
  const [showsSource, setShowsSource] = useState(false)
  const [sourcePreview, setSourcePreview] = useState('')
  const [importingSource, setImportingSource] = useState(false)
  const [fallback, setFallback] = useState(null)
  const [fallbackText, setFallbackText] = useState('')
  // Import only after actual source edits. All flushes read runtime.source while
  // the hidden Lexical tree is being rebuilt from the authoritative text.
  function restoreRenderedDocument() {
    const token = runtime.loadToken
    const source = runtime.source
    cancelOutline()
    setImportingSource(true)
    runtime.programmatic = true
    const pending = importDocument(source, (value) => editorRef.current?.setMarkdown(value)).then(
      async () => {
        await nextFrame()
        if (runtime.loadToken !== token || renderImport !== pending) return
        if (!runtime.fallback) {
          applyOutline(beginTracking(source, runtime.outline), true)
          runtime.editor?.dispatchCommand(CLEAR_HISTORY_COMMAND, undefined)
        }
        sourceNeedsImport = runtime.source !== source
        runtime.programmatic = false
        renderImport = null
        setImportingSource(false)
        if (sourceNeedsImport && !runtime.fallback && !runtime.showsSource)
          return restoreRenderedDocument()
        refreshSearch()
        updateSourceHistory()
      },
    )
    renderImport = pending
    return pending
  }

  function fallbackEdit(
    value,
    history = true,
    force = false,
    endings = exportedEndings(runtime.lineEndings, runtime.source, value),
  ) {
    if (!runtime.loaded || (value === runtime.source && runtime.lineEndings === endings)) return
    runtime.sourceEdited = true
    if (history) sourceHistory.record(runtime.source, value, !force, runtime.lineEndings, endings)
    runtime.lineEndings = endings
    sourceNeedsImport = !runtime.fallback
    if (runtime.fallback) setFallbackText(value)
    else setSourcePreview(value)
    changed(value)
    updateSourceHistory()
  }

  useEffect(() => {
    refreshSearch()
    refreshHeadingElements()
  }, [showsSource])

  useEffect(() => {
    const endReadingInteractions = installReadingInteractions()
    mountCount++
    runtime.applyFallback = fallbackEdit
    runtime.updateSourcePreview = setSourcePreview
    async function applyHistory(command) {
      if (runtime.composing) return
      if (renderImport) await renderImport
      if (runtime.sourceEdited || runtime.fallback) {
        syncDocument()
        let endings = runtime.lineEndings
        const value = sourceHistory.step(runtime.source, command === 'redo', (value) => {
          endings = value
        })
        if (value === runtime.source && endings === runtime.lineEndings) return
        fallbackEdit(value, false, false, endings)
        if (!runtime.fallback && !runtime.showsSource) await restoreRenderedDocument()
        updateSourceHistory()
        return
      }
      nativeHistoryDirection = command === 'redo'
      try {
        ;(runtime.historyTarget || runtime.activeEditor || runtime.editor)?.dispatchCommand(
          command === 'undo' ? UNDO_COMMAND : REDO_COMMAND,
          undefined,
        )
        await nextFrame()
        syncDocument()
      } finally {
        nativeHistoryDirection = null
      }
      refreshSearch()
      if (runtime.historyTarget === runtime.editor) {
        runtime.canUndo = runtime.history.undoStack.length > 0
        runtime.canRedo = runtime.history.redoStack.length > 0
        postHistory()
      }
    }
    let historyCommands = Promise.resolve()
    function queueHistory(command) {
      const token = runtime.loadToken
      const next = historyCommands.then(() => {
        if (token === runtime.loadToken) return applyHistory(command)
      })
      historyCommands = next.catch(() => {})
      return next
    }
    window.MyEditor = {
      async load(options) {
        const token = ++runtime.loadToken
        finishCompositionWaits()
        cancelWheel()
        resetSearch()
        cancelOutline()
        stopTracking()
        pendingPosted = false
        runtime.outline = []
        const previousY = window.scrollY
        runtime.programmatic = true
        runtime.loaded = false
        runtime.sessionID = options.sessionID
        runtime.revision = options.revision
        document.querySelector('.reading-lightbox')?.close()
        configureImages(options, true)
        runtime.validation = !!options.validation
        runtime.sequence = 0
        runtime.source = options.source
        runtime.composing = false
        runtime.fallback = false
        runtime.canUndo = false
        runtime.canRedo = false
        runtime.historyTarget = null
        runtime.cellDirty = false
        sourceHistory = new SourceHistory()
        runtime.sourceEdited = false
        runtime.lineEndings = options.lineEndings ?? null
        sourceNeedsImport = false
        renderImport = null
        setImportingSource(false)
        resetNavigation()
        setFallback(null)
        setFallbackText(options.source)
        await importDocument(options.source, (source) => editorRef.current?.setMarkdown(source))
        if (token !== runtime.loadToken) return
        await nextFrame()
        if (token !== runtime.loadToken) return
        runtime.editor?.dispatchCommand(CLEAR_HISTORY_COMMAND, undefined)
        if (runtime.editor && runtime.history) {
          runtime.history.current = {
            editor: runtime.editor,
            editorState: runtime.editor.getEditorState(),
          }
        }
        runtime.programmatic = false
        runtime.loaded = true
        if (runtime.fallback) {
          try {
            applyOutline(extractOutline(options.source), true)
          } catch {
            applyOutline([], true)
          }
        } else applyOutline(beginTracking(options.source, []), true)
        this.configure(options)
        postHistory()
        post('loaded')
        if (options.preserveScroll) requestAnimationFrame(() => window.scrollTo(0, previousY))
      },
      setAppearance(appearance, resolvedDarkAppearance) {
        document.documentElement.dataset.appearance = appearance
        // AppKit owns appearance for both the window and this embedded document.
        // WebKit media events can arrive later with a different/stale appearance.
        document.documentElement.classList.toggle(
          'dark-theme',
          appearance === 'dark' || (appearance === 'system' && resolvedDarkAppearance === true),
        )
        return true
      },
      configure(options) {
        const layoutKey = JSON.stringify([
          options.readOnly,
          options.fontPercent,
          options.contentFontFace,
          options.showsSource,
          options.railOffset,
          options.bodyOpticalOffset,
        ])
        const layoutChanged = appliedLayoutKey !== layoutKey
        const restorePosition = layoutChanged ? captureReadingPosition() : () => {}
        appliedLayoutKey = layoutKey
        const wasReadOnly = runtime.readOnly
        // The source preview shows exported Markdown; export pending edits first.
        if (options.showsSource && !runtime.showsSource) {
          commitRichInput()
          syncDocument()
        }
        const leavingSource = runtime.showsSource && !options.showsSource
        if (runtime.showsSource !== !!options.showsSource) sourceHistory.lastInput = 0
        runtime.showsSource = !!options.showsSource
        if (leavingSource && !runtime.fallback) {
          if (sourceNeedsImport) restoreRenderedDocument()
          else syncDocument()
        }
        setShowsSource(runtime.showsSource)
        setSourcePreview(runtime.source)
        runtime.readOnly = options.readOnly
        setReadOnly(options.readOnly)
        document.documentElement.style.setProperty(
          '--font-scale',
          String(options.fontPercent / 100),
        )
        applyEditorFonts(document.documentElement, options)
        document.documentElement.style.setProperty(
          '--rail-offset',
          String(Math.max(0, Number(options.railOffset) || 0)) + 'px',
        )
        document.documentElement.style.setProperty(
          '--body-optical-offset',
          String(Math.max(0, Number(options.bodyOpticalOffset) || 0)) + 'px',
        )
        const accent = /^#[\da-f]{6}$/i.test(options.accent || '') ? options.accent : '#007aff'
        document.documentElement.style.setProperty('--accent-color', accent)
        const rgb = [1, 3, 5].map((index) => parseInt(accent.slice(index, index + 2), 16) / 255)
        const light = rgb.map((value) =>
          value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
        )
        document.documentElement.style.setProperty(
          '--accent-ink',
          light[0] * 0.2126 + light[1] * 0.7152 + light[2] * 0.0722 > 0.179 ? '#111111' : '#ffffff',
        )
        document.documentElement.classList.toggle('read-only', options.readOnly)
        if (options.readOnly)
          requestAnimationFrame(() =>
            markLatinParagraphs(document.querySelector('.document-content')),
          )
        this.setAppearance(options.appearance, options.resolvedDarkAppearance)
        if (!options.readOnly && wasReadOnly && !options.preserveFocus) {
          requestAnimationFrame(focusReadingPosition)
        }
        cancelWheel()
        refreshSearch()
        if (layoutChanged) {
          const generation = ++layoutGeneration
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              if (generation !== layoutGeneration) return
              restorePosition()
              refreshHeadingElements()
              refreshSearch()
            }),
          )
        }
        if (!options.readOnly || options.showsSource)
          document.querySelector('.reading-lightbox')?.close()
        configureImages(options)
      },
      // Native reads the source from the reply; calls made inside the page
      // (search and replace) also notify native of the exported change.
      async flush(commitComposition = false, notify = false) {
        const revision = runtime.revision
        if (renderImport) await renderImport
        if (commitComposition && runtime.composing) {
          document.activeElement?.blur()
          await Promise.resolve()
        }
        if (runtime.composing) await new Promise((resolve) => compositionWaiters.add(resolve))
        // A hidden system tab may not receive animation frames. Lexical's public
        // force-commit read drains updates without waiting for the view to paint.
        if (!runtime.fallback && !sourceNeedsImport) commitRichInput()
        await Promise.resolve()
        if (!runtime.loaded || runtime.composing || revision !== runtime.revision)
          return { ok: false }
        syncDocument({ notify })
        return {
          ok: true,
          source: runtime.source,
          sequence: runtime.sequence,
          lineEndings: runtime.lineEndings,
          sourceEdited: runtime.sourceEdited,
          revision: runtime.revision,
          sessionID: runtime.sessionID,
        }
      },
      undo() {
        return queueHistory('undo')
      },
      redo() {
        return queueHistory('redo')
      },
      navigate,
      navigateFragment,
      navigateHistory,
      addWheelDelta,
      cancelWheel,
      search,
      clearSearch,
      replace,
      inspect() {
        return {
          loaded: runtime.loaded,
          readOnly: runtime.readOnly,
          showsSource: runtime.showsSource,
          composing: runtime.composing,
          fallback: runtime.fallback,
          sequence: runtime.sequence,
          source: runtime.source,
          headings: runtime.outline,
          canUndo: runtime.canUndo,
          canRedo: runtime.canRedo,
          mountCount,
          search: inspectSearch(),
          sync: {
            ...inspectSync(),
            undoDepth: runtime.history?.undoStack.length,
            historyOwner: runtime.historyTarget === runtime.editor ? 'document' : 'nested',
            lineEndings: runtime.lineEndings,
            sourceEdited: runtime.sourceEdited,
            lastSync: syncTiming,
            log: syncLog.slice(-20),
          },
          headingCount: document.querySelectorAll(
            '.document-content h1,.document-content h2,.document-content h3,.document-content h4,.document-content h5,.document-content h6',
          ).length,
        }
      },
      validationEditSource(from, to, text) {
        if (!runtime.validation || !runtime.showsSource)
          throw new Error('Validation source view required')
        return sourceViews.get('source-preview')?.replace(runtime.source, [{ from, to }], text)
      },
      async validationEdit(text) {
        if (!runtime.validation) throw new Error('Validation is not enabled')
        runtime.editor.update(
          () => {
            $getRoot().append($createParagraphNode().append($createTextNode(text)))
          },
          { discrete: true },
        )
        syncDocument()
        await nextFrame()
        return this.inspect()
      },
      // Appends text to the last text of top-level block `index` as one edit.
      async validationEditBlock(index, text) {
        if (!runtime.validation) throw new Error('Validation is not enabled')
        runtime.historyTarget = runtime.editor
        runtime.editor.update(
          () => {
            const block = $getRoot().getChildAtIndex(index)
            const last = block?.getLastDescendant?.()
            if ($isTextNode(last)) last.setTextContent(last.getTextContent() + text)
            else block?.append?.($createTextNode(text))
          },
          { discrete: true },
        )
        syncDocument()
        await nextFrame()
        return this.inspect()
      },
    }
    post('ready')
    return () => {
      cancelWheel()
      cancelOutline()
      runtime.updateSourcePreview = null
      endReadingInteractions()
      delete window.MyEditor
    }
  }, [])

  return (
    <main
      id="document-stage"
      className={`editor-stage${showsSource || fallback ? ' source-stage' : ''}`}
      onKeyDownCapture={(event) => {
        if (runtime.sourceEdited && event.metaKey && event.key.toLowerCase() === 'z') {
          event.preventDefault()
          event.stopPropagation()
          if (event.shiftKey) window.MyEditor.redo()
          else window.MyEditor.undo()
        }
      }}
      onBeforeInputCapture={(event) => {
        if (runtime.loaded && !runtime.programmatic && !runtime.readOnly) {
          const inSource = !!event.target.closest?.('[data-source-key]')
          runtime.historyTarget = inSource ? runtime.editor : runtime.activeEditor
          runtime.cellDirty = !inSource && !!event.target.closest?.('td,th')
          markPending()
          // Settles the native pending marker even when the input changes nothing.
          if (runtime.fallback || runtime.showsSource)
            requestAnimationFrame(() => {
              if (pendingPosted) publish(false)
            })
          else scheduleExport(() => syncDocument())
        }
      }}
      onCompositionStartCapture={() => {
        runtime.composing = true
        post('composition', { composing: true })
      }}
      onCompositionEndCapture={() => {
        runtime.composing = false
        queueMicrotask(() => {
          if (runtime.fallback || runtime.showsSource) {
            if (pendingPosted) publish(false)
          } else syncDocument()
          post('composition', { composing: false })
          finishCompositionWaits()
        })
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          requestAnimationFrame(() => {
            if (runtime.loaded) post('blur')
          })
        }
      }}
    >
      {fallback && (
        <div className="fallback-notice" role="status">
          此文档包含暂未支持的语法，已保留完整原文。
        </div>
      )}
      <div style={fallback || showsSource ? { display: 'none' } : undefined}>
        <MDXEditor
          ref={editorRef}
          markdown=""
          readOnly={readOnly || importingSource}
          trim={false}
          contentEditableClassName="document-content"
          plugins={pluginsWithImages}
          suppressHtmlProcessing={true}
          toMarkdownOptions={markdownOutput}
          placeholder={readOnly ? '' : '开始写作…'}
          onError={({ source, error }) => {
            abandonImport()
            runtime.fallback = true
            setFallback(error)
            setFallbackText(source || runtime.source)
            post('notice', { message: '原文模式 · 内容完整保留' })
          }}
        />
      </div>
      {showsSource && !fallback && (
        <div className="source-fallback">
          <SourceEditor
            value={sourcePreview}
            readOnly={readOnly}
            onChange={fallbackEdit}
            nodeKey="source-preview"
            fullDocument
            label="Markdown 源码"
          />
        </div>
      )}
      {fallback && (
        <div className="source-fallback">
          <SourceEditor
            value={fallbackText}
            readOnly={readOnly}
            onChange={fallbackEdit}
            nodeKey="fallback"
            fullDocument
            label="全文 Markdown 原文"
          />
        </div>
      )}
    </main>
  )
}

createRoot(document.getElementById('root')).render(
  <>
    <App />
    <PageScrollbar />
  </>,
)
