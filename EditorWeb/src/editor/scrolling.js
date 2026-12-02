import { $getNearestNodeFromDOMNode, $isTextNode, SKIP_SCROLL_INTO_VIEW_TAG } from 'lexical'
import { sourceViews } from '../search/searchPresentation.js'
import { runtime, post } from '../bridge/engineBridge.js'

let frame = 0
let start = 0
let target = 0
let startedAt = 0
let activeHeading = null
let scrollFrame = 0
let headingElements = []
let clickedCaret = null
const back = []
const forward = []

function postNavigation() {
  post('navigationHistory', { canBack: !!back.length, canForward: !!forward.length })
}

export function resetNavigation() {
  back.length = 0
  forward.length = 0
  clickedCaret = null
  activeHeading = null
  headingElements = []
  postNavigation()
}

function rememberJump(position) {
  if (typeof position !== 'number') return
  if (back.at(-1) !== position) back.push(position)
  if (back.length > 30) back.shift()
  forward.length = 0
  postNavigation()
}

export function navigateHistory(isForward) {
  const from = isForward ? forward : back
  const to = isForward ? back : forward
  if (!from.length) return
  cancelWheel()
  to.push(window.scrollY)
  window.scrollTo(0, from.pop())
  postNavigation()
}

export function jumpToElement(element) {
  if (!element) return false
  const from = window.scrollY
  element.scrollIntoView({ block: 'start', behavior: 'instant' })
  rememberJump(from)
  return true
}

export function headingSlugs(headings) {
  const used = new Set()
  return headings.map(({ title }) => {
    const base = title
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}_\s-]/gu, '')
      .replace(/\s/g, '-')
    let slug = base,
      n = 0
    while (used.has(slug)) slug = base + '-' + ++n
    used.add(slug)
    return slug
  })
}

export function navigateFragment(fragment) {
  const slugs = headingSlugs(runtime.outline)
  const heading = runtime.outline.find(
    (item, index) => slugs[index] === fragment || item.id === fragment,
  )
  if (heading) return navigate(heading.id, true)
  return jumpToElement(document.getElementById(fragment))
}

function currentSourceView() {
  return sourceViews.get(runtime.fallback ? 'fallback' : 'source-preview')
}

function clickPosition(event) {
  if (
    !runtime.readOnly ||
    !event.target.closest?.('.document-content') ||
    event.target.closest('a,button,input,[data-lexical-decorator]')
  )
    return
  const range = document.caretRangeFromPoint(event.clientX, event.clientY)
  if (range?.startContainer.nodeType === Node.TEXT_NODE)
    clickedCaret = { node: range.startContainer, offset: range.startOffset }
}

export function focusReadingPosition() {
  if (runtime.readOnly) return
  if (runtime.fallback || runtime.showsSource) {
    currentSourceView()?.focusAtViewport()
    return
  }
  const body = document.querySelector('.document-content')
  if (!body) return
  let point = clickedCaret
  if (
    !point?.node.isConnected ||
    point.node.parentElement.getBoundingClientRect().bottom < 0 ||
    point.node.parentElement.getBoundingClientRect().top >= innerHeight
  ) {
    const first = [...body.children].find((element) => element.getBoundingClientRect().bottom > 0)
    const text = first && document.createTreeWalker(first, NodeFilter.SHOW_TEXT).nextNode()
    point = text && { node: text, offset: 0 }
  }
  body.focus({ preventScroll: true })
  if (point)
    runtime.editor.update(
      () => {
        const node = $getNearestNodeFromDOMNode(point.node)
        if ($isTextNode(node)) {
          const offset = Math.min(point.offset, node.getTextContentSize())
          node.select(offset, offset)
        }
      },
      { tag: SKIP_SCROLL_INTO_VIEW_TAG },
    )
}

function followLink(event) {
  if (!runtime.readOnly || event.defaultPrevented || event.button !== 0) return
  if (event.target.closest?.('.document-content img,.document-content .diagram-preview svg')) return
  const link = event.target.closest?.('.document-content a[href]')
  if (!link || link.closest('[data-footnote-action]')) return
  const href = link.getAttribute('href')
  event.preventDefault()
  event.stopPropagation()
  if (href.startsWith('#')) {
    try {
      navigateFragment(decodeURIComponent(href.slice(1)))
    } catch {
      /* Invalid fragment. */
    }
  } else post('openLink', { href })
}
window.addEventListener('pointerdown', clickPosition, true)
window.addEventListener('click', followLink, true)

// Keep the visible paragraph in place when reading typography changes to editing typography.
export function captureReadingPosition() {
  if (runtime.fallback || runtime.showsSource || window.scrollY < 1) return () => {}
  const body = document.querySelector('.document-content')
  if (!body) return () => {}
  const bounds = body.getBoundingClientRect()
  const x = Math.max(1, Math.min(innerWidth - 1, bounds.left + bounds.width / 2))
  const element = document
    .elementFromPoint(x, 80)
    ?.closest('p, li, h1, h2, h3, h4, h5, h6, blockquote')
  if (!element || !body.contains(element)) return () => {}
  const top = element.getBoundingClientRect().top
  return () => {
    if (element.isConnected) window.scrollBy(0, element.getBoundingClientRect().top - top)
  }
}

export function cancelWheel() {
  if (frame) cancelAnimationFrame(frame)
  frame = 0
}
export function addWheelDelta(delta) {
  if (!runtime.readOnly || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    window.scrollBy(0, delta)
    return
  }
  const current = window.scrollY
  const remaining = frame ? target - current : 0
  const sameDirection = Math.sign(remaining) === Math.sign(delta)
  target = Math.max(
    0,
    Math.min(
      document.documentElement.scrollHeight - innerHeight,
      current + delta + (sameDirection ? remaining : 0),
    ),
  )
  start = current
  startedAt = performance.now()
  cancelWheel()
  function advance(time) {
    const t = Math.min(1, (time - startedAt) / 180)
    window.scrollTo(0, start + (target - start) * (1 - (1 - t) ** 3))
    frame = t < 1 ? requestAnimationFrame(advance) : 0
  }
  frame = requestAnimationFrame(advance)
}

export function refreshHeadingElements() {
  headingElements = [
    ...document.querySelectorAll(
      '.document-content h1, .document-content h2, .document-content h3, .document-content h4, .document-content h5, .document-content h6',
    ),
  ].filter((element) => !element.closest('[data-lexical-decorator],[data-html-preview]'))
  activeHeading = null
  observeScroll()
}

function observeScroll() {
  if (scrollFrame) return
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0
    if (!runtime.loaded || !runtime.outline.length) return
    let index = 0
    if (runtime.fallback || runtime.showsSource) {
      const offset = currentSourceView()?.topOffset()
      if (offset === undefined) return
      for (let i = 1; i < runtime.outline.length && runtime.outline[i].offset <= offset; i++)
        index = i
    } else {
      if (!headingElements.length) return
      for (let i = 0; i < headingElements.length; i++) {
        if (headingElements[i].getBoundingClientRect().top <= 110) index = i
        else break
      }
    }
    const id = runtime.outline[index]?.id
    if (id && id !== activeHeading) {
      activeHeading = id
      post('activeHeading', { id })
    }
  })
}

export function navigate(id, smooth = false) {
  cancelWheel()
  const from = window.scrollY
  const index = runtime.outline.findIndex((item) => item.id === id)
  if (index < 0) return
  if (runtime.fallback || runtime.showsSource) {
    const view = sourceViews.get(runtime.fallback ? 'fallback' : 'source-preview')
    if (!view) return
    view.navigate(runtime.outline[index].offset)
  } else {
    refreshHeadingElements()
    const element = headingElements[index]
    if (!element) return
    const behavior =
      smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant'
    element.scrollIntoView({ block: 'start', behavior })
    if (!runtime.readOnly) {
      const range = document.createRange()
      range.selectNodeContents(element)
      range.collapse(true)
      const selection = getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      document.querySelector('.document-content')?.focus({ preventScroll: true })
    }
  }
  rememberJump(from)
  activeHeading = id
  post('activeHeading', { id })
}

window.addEventListener('scroll', observeScroll, { passive: true })
window.addEventListener(
  'resize',
  () => {
    cancelWheel()
    observeScroll()
  },
  { passive: true },
)
window.addEventListener('pointerdown', cancelWheel, { passive: true })
window.addEventListener('keydown', cancelWheel)
