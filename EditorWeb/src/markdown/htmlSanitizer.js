import { previewImage } from './readingImages.js'

const tags = new Set(
  'h1 h2 h3 h4 h5 h6 p div span img picture source a details summary kbd sup sub br hr strong b em i u s del ins code pre mark small abbr blockquote ul ol li dl dt dd table thead tbody tfoot tr th td figure figcaption'.split(
    ' ',
  ),
)
const plainAttributes = new Set(
  'alt title width height open colspan rowspan start reversed dir lang'.split(' '),
)
function safeLink(raw) {
  const href = raw.trim()
  if (!href || /[\u0000-\u001f\\]/.test(href) || href.startsWith('//')) return ''
  const url = URL.parse(href, 'myeditor-app://editor/')
  if (!url || !['http:', 'https:', 'mailto:', 'myeditor-app:'].includes(url.protocol)) return ''
  if (url.protocol === 'myeditor-app:' && /^[a-z][\w+.-]*:/i.test(href)) return ''
  return href
}

// Template contents stay inert. Rebuild approved elements from scratch, and
// apply image policy before assigning any resource-bearing attribute.
export function sanitizeHTML(value) {
  const template = document.createElement('template')
  template.innerHTML = value
  const output = document.createElement('template')
  function clean(node, parent) {
    if (node.nodeType === Node.TEXT_NODE) {
      parent.append(node.textContent)
      return
    }
    if (
      node.nodeType !== Node.ELEMENT_NODE ||
      node.namespaceURI !== 'http://www.w3.org/1999/xhtml' ||
      !tags.has(node.localName)
    )
      return
    // A picture always uses its fallback img. Choosing a srcset candidate in
    // the browser would break per-URL consent when the viewport or DPR changes.
    if (node.localName === 'source') return
    const element = output.content.ownerDocument.createElement(node.localName)
    for (const { name, value } of node.attributes) {
      if (plainAttributes.has(name)) element.setAttribute(name, value)
      else if (name === 'align' && /^(left|center|right)$/i.test(value))
        element.dataset.align = value.toLowerCase()
      else if (name === 'href' && node.localName === 'a') {
        const href = safeLink(value)
        if (href) element.setAttribute('href', href)
      } else if (name === 'src' && node.localName === 'img') {
        const src = previewImage(value, node.getAttribute('alt') || '')
        if (src) element.setAttribute('src', src)
      }
    }
    for (const child of node.childNodes) clean(child, element)
    parent.append(element)
  }
  for (const child of template.content.childNodes) clean(child, output.content)
  if (!output.content.textContent.trim() && !output.content.querySelector('img[src],hr,br'))
    return ''
  return output.innerHTML
}
