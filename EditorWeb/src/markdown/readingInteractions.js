import { $getNearestNodeFromDOMNode, getNearestEditorFromDOMNode } from 'lexical'
import { runtime } from '../bridge/engineBridge.js'
import { allowImage, markPreview } from './readingImages.js'

const alertPattern = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?=\s|$)/i
let calloutsPending = false
function refreshCallouts() {
  if (calloutsPending) return
  calloutsPending = true
  queueMicrotask(() => {
    calloutsPending = false
    const labels = new Highlight()
    const delimiters = new Highlight()
    for (const quote of document.querySelectorAll('.document-content blockquote')) {
      const first = document.createTreeWalker(quote, NodeFilter.SHOW_TEXT).nextNode()
      const marker = first && runtime.readOnly && alertPattern.exec(first.data)
      if (!marker) {
        if (quote.hasAttribute('data-callout')) {
          delete quote.dataset.callout
          quote.removeAttribute('role')
          quote.removeAttribute('aria-label')
        }
        continue
      }
      const label = marker[1]
      quote.dataset.callout = label.toLowerCase()
      quote.setAttribute('role', 'note')
      quote.setAttribute('aria-label', label.toUpperCase())
      // Preserve every text offset used by both Lexical and full-text search.
      // The marker's brackets provide the badge's visual padding.
      const start = marker[0].indexOf('[')
      const add = (set, from, to) => {
        const range = document.createRange()
        range.setStart(first, from)
        range.setEnd(first, to)
        set.add(range)
      }
      add(delimiters, start, start + 2)
      add(labels, start + 2, start + 2 + label.length)
      add(delimiters, start + 2 + label.length, start + 3 + label.length)
    }
    if (labels.size) {
      CSS.highlights.set('reader-callout-label', labels)
      CSS.highlights.set('reader-callout-delimiters', delimiters)
    } else {
      CSS.highlights.delete('reader-callout-label')
      CSS.highlights.delete('reader-callout-delimiters')
    }
  })
}
// LinkNode formats a bare filename like ARCHITECTURE.md as an HTTPS host.
// Keep the authored document path on the anchor for native navigation and link previews.
function restoreDocumentHref(anchor) {
  const editor = getNearestEditorFromDOMNode(anchor)
  if (!editor) return
  const href = editor.getEditorState().read(
    () => {
      const node = $getNearestNodeFromDOMNode(anchor)
      return node?.getType() === 'link' ? node.getURL() : null
    },
    { editor },
  )
  if (
    !href ||
    href === anchor.getAttribute('href') ||
    href.startsWith('//') ||
    /[\u0000-\u001f\u007f\\]/.test(href)
  )
    return
  const target = URL.parse(href, 'myeditor-app://editor/')
  if (!target || !/\.(?:md|markdown|mdown|mkd|mkdn)$/i.test(target.pathname)) return
  const relative =
    target.protocol === 'myeditor-app:' &&
    target.host === 'editor' &&
    !/^[a-z][\w+.-]*:/i.test(href)
  const file = target.protocol === 'file:' && (!target.host || target.host === 'localhost')
  if (relative || file) anchor.setAttribute('href', href)
}
function updateElement(element) {
  if (element.matches('a[href]')) restoreDocumentHref(element)
  if (element.matches('img')) markPreview(element)
  if (element.matches('blockquote')) refreshCallouts()
  if (element.matches('table') && !element.closest('[data-html-preview]')) {
    element.parentElement?.classList.add('reading-table-scroll')
    const columns =
      element.querySelector('colgroup')?.children.length || element.rows[0]?.cells.length || 1
    element.style.setProperty('--reading-table-min', columns * 70 + 'px')
  }
}
function scan(element) {
  if (!(element instanceof Element)) return
  if (!element.closest('.document-content') && !element.querySelector('.document-content')) return
  if (element.matches('a[href],img,blockquote,table')) updateElement(element)
  for (const child of element.querySelectorAll('a[href],img,blockquote,table')) updateElement(child)
  const quote = element.closest('blockquote')
  if (quote) updateElement(quote)
}
export function installReadingInteractions() {
  const root = document.getElementById('root')
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'attributes') updateElement(record.target)
      else {
        for (const child of record.addedNodes) scan(child)
        if (
          CSS.highlights.has('reader-callout-label') &&
          [...record.removedNodes].some(
            (node) =>
              node.nodeType === Node.ELEMENT_NODE &&
              (node.matches('blockquote') || node.querySelector('blockquote')),
          )
        )
          refreshCallouts()
      }
    }
  })
  observer.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['src', 'alt', 'href'],
  })
  let reading = runtime.readOnly
  const modeObserver = new MutationObserver(() => {
    if (reading === runtime.readOnly) return
    reading = runtime.readOnly
    refreshCallouts()
  })
  modeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
  const click = async (event) => {
    if (!runtime.readOnly || runtime.showsSource || runtime.fallback) return
    const target = event.target.closest?.(
      '.document-content img,.document-content .diagram-preview svg',
    )
    if (!target) return
    event.preventDefault()
    event.stopPropagation()
    if (target.dataset.blockedRemoteSrc) {
      await allowImage(target)
    } else if (
      target.tagName.toLowerCase() === 'svg' ||
      (target.complete && target.naturalWidth && !target.src.includes('imgLoadError'))
    ) {
      const token = runtime.loadToken
      const { showLightbox } = await import('./lightbox.js')
      if (token === runtime.loadToken && runtime.readOnly && target.isConnected)
        showLightbox(target)
    }
  }
  document.addEventListener('click', click, true)
  return () => {
    observer.disconnect()
    modeObserver.disconnect()
    document.removeEventListener('click', click, true)
  }
}
