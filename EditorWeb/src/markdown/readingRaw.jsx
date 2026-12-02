import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { createPortal } from 'react-dom'
import { jumpToElement } from '../editor/scrolling.js'
import { runtime } from '../bridge/engineBridge.js'
import { parseMarkdown } from './markdown.js'
import { subscribeImages, imageVersion } from './readingImages.js'
import { sanitizeHTML } from './htmlSanitizer.js'

function HTMLPreview({ value, inline, source }) {
  const [expanded, setExpanded] = useState(false)
  const version = useSyncExternalStore(subscribeImages, imageVersion)
  const html = useMemo(() => sanitizeHTML(value), [value, version])
  if (!html) return source
  const Container = inline ? 'span' : 'div'
  return (
    <Container className="reading-html" data-html-preview="">
      {expanded ? source : <Container dangerouslySetInnerHTML={{ __html: html }} />}
      <button
        type="button"
        className="html-source-toggle"
        aria-pressed={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        {expanded ? '查看预览' : '查看源码'}
      </button>
    </Container>
  )
}

function Formula({ value, display }) {
  const [result, setResult] = useState(null)
  useEffect(() => {
    let active = true
    const tex = value.slice(display ? 2 : 1, display ? -2 : -1)
    import('katex')
      .then(({ default: katex }) => {
        const html = katex.renderToString(tex, {
          output: 'mathml',
          displayMode: display,
          throwOnError: true,
          trust: false,
        })
        const template = document.createElement('template')
        template.innerHTML = html
        const markup = template.content.querySelector('math')?.outerHTML
        if (active && markup) setResult({ value, markup })
      })
      .catch(() => {
        if (active) setResult(null)
      })
    return () => {
      active = false
    }
  }, [value, display])
  if (result?.value !== value) return value
  return (
    <span
      className={display ? 'reading-math block-math' : 'reading-math'}
      dangerouslySetInnerHTML={{ __html: result.markup }}
    />
  )
}

let lastSource,
  noteIndex = new Map()
function footnotes() {
  if (lastSource === runtime.source) return noteIndex
  lastSource = runtime.source
  const index = new Map(),
    order = new Map()
  function walk(node) {
    if (node.type === 'footnoteReference' && !order.has(node.identifier))
      order.set(node.identifier, order.size + 1)
    if (node.type === 'footnoteDefinition' && !index.has(node.identifier)) {
      const raw = lastSource.slice(node.position.start.offset, node.position.end.offset)
      index.set(node.identifier, {
        text: raw
          .replace(/^\[\^[^\]]+\]:\s*/, '')
          .replace(/\n {1,4}/g, '\n')
          .trim(),
        offset: node.position.start.offset,
      })
    }
    node.children?.forEach(walk)
  }
  walk(parseMarkdown(lastSource))
  for (const [id, note] of index) note.number = order.get(id) ?? id
  noteIndex = index
  return index
}
const lastReferences = new WeakMap()
function Footnote({ id, definition, source }) {
  const note = footnotes().get(id)
  const [open, setOpen] = useState(false)
  const target = useRef(null),
    card = useRef(null),
    timer = useRef(null)
  function schedule(next, delay) {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setOpen(next), delay)
  }
  useEffect(() => () => clearTimeout(timer.current), [])
  useLayoutEffect(() => {
    if (!open || !card.current || !target.current) return
    const place = () => {
      const anchor = target.current.getBoundingClientRect(),
        box = card.current.getBoundingClientRect()
      card.current.style.left =
        Math.max(8, Math.min(anchor.left, innerWidth - box.width - 8)) + 'px'
      card.current.style.top =
        Math.max(
          8,
          anchor.bottom + box.height + 10 <= innerHeight
            ? anchor.bottom + 4
            : anchor.top - box.height - 4,
        ) + 'px'
    }
    place()
    window.addEventListener('scroll', place, { passive: true })
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place)
      window.removeEventListener('resize', place)
    }
  }, [open])
  if (!note) return source
  const anchor = 'fn-' + id
  if (definition)
    return (
      <aside className="footnote-definition" id={anchor}>
        <span>{note.number}.</span> {note.text}{' '}
        <button
          type="button"
          data-footnote-action=""
          aria-label="返回脚注引用"
          onClick={(event) => {
            const current = lastReferences.get(event.currentTarget.parentElement)
            const ref = current?.isConnected
              ? current
              : document.querySelector('[data-note-ref="' + CSS.escape(id) + '"]')
            if (ref) jumpToElement(ref)
          }}
        >
          ↩
        </button>
      </aside>
    )
  return (
    <sup className="footnote-ref">
      <button
        type="button"
        data-footnote-action=""
        data-note-ref={id}
        aria-label={'脚注 ' + note.number}
        ref={target}
        onPointerEnter={() => schedule(true, 120)}
        onPointerLeave={() => schedule(false, 140)}
        onFocus={() => schedule(true, 0)}
        onBlur={() => schedule(false, 100)}
        onClick={() => {
          const dest = document.getElementById(anchor)
          if (!dest) return
          clearTimeout(timer.current)
          setOpen(false)
          lastReferences.set(dest, target.current)
          jumpToElement(dest)
        }}
      >
        [{note.number}]
      </button>
      {open &&
        createPortal(
          <div
            className="footnote-card"
            role="tooltip"
            ref={card}
            onPointerEnter={() => clearTimeout(timer.current)}
            onPointerLeave={() => schedule(false, 120)}
          >
            {note.text}
          </div>,
          document.body,
        )}
    </sup>
  )
}

export function ReadingRaw({ value, inline, source }) {
  if (/^\s*</.test(value)) return <HTMLPreview value={value} inline={inline} source={source} />
  const note = /^\[\^([^\]\n]+)\](:|$)/.exec(value)
  if (note) return <Footnote id={note[1].toLowerCase()} definition={!!note[2]} source={source} />
  const clean = value.trim()
  if (/^\$\$[\s\S]+\$\$$/.test(clean)) return <Formula value={clean} display />
  if (/^\$(?!\$)[^\n]+\$$/.test(clean)) return <Formula value={clean} display={false} />
  return source
}
