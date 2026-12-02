import { imagePreviewURL } from './markdown.js'
import { post, runtime } from '../bridge/engineBridge.js'

let allRemote = false
let resourceBase = ''
let version = 0
let timer
const allowed = new Set()
const blocked = new Set()
const placeholderSources = new Map()
const placeholderIDs = new Map()
const subscribers = new Set()

export const subscribeImages = (listener) => {
  subscribers.add(listener)
  return () => subscribers.delete(listener)
}
export const imageVersion = () => version
function notify() {
  version++
  subscribers.forEach((listener) => listener())
}
function publishBlocked() {
  clearTimeout(timer)
  timer = setTimeout(() => post('remoteImages', { blocked: blocked.size }), 35)
}
export function configureImages(options, newLoad = false) {
  if (!newLoad && allRemote === !!options.remoteImages && resourceBase === options.resourceBase)
    return
  allRemote = !!options.remoteImages
  resourceBase = options.resourceBase || ''
  if (newLoad) {
    clearTimeout(timer)
    allowed.clear()
    placeholderSources.clear()
    placeholderIDs.clear()
  }
  blocked.clear()
  publishBlocked()
  notify()
}
export function imageAccess(action, parameters) {
  return window.webkit.messageHandlers.imageAccess.postMessage({
    sessionID: runtime.sessionID,
    revision: runtime.revision,
    action,
    ...parameters,
  })
}

const xmlText = (value) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
function placeholder(url, alt) {
  const name = Array.from(alt.trim() || '网络图片')
  const label = xmlText(name.length > 26 ? name.slice(0, 25).join('') + '…' : name.join(''))
  const host = xmlText(url.hostname)
  if (!placeholderIDs.has(url.href)) placeholderIDs.set(url.href, placeholderIDs.size + 1)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="336" height="78" viewBox="0 0 336 78"><metadata>${placeholderIDs.get(url.href)}</metadata><style>.labels{fill:#656565}@media(prefers-color-scheme:dark){.labels{fill:#c5c5c5}}</style><rect x=".5" y=".5" width="335" height="77" rx="10" fill="#888" fill-opacity=".10" stroke="#888" stroke-opacity=".28"/><g fill="none" stroke="#858585" stroke-width="1.6"><rect x="17" y="26" width="28" height="24" rx="4"/><path d="m18 46 8-8 5 4 5-7 8 10"/><circle cx="25" cy="33" r="2"/></g><g class="labels" font-family="system-ui,sans-serif"><text x="58" y="29" font-size="14" font-weight="600">${label}</text><text x="58" y="51" font-size="11">${host} · 点击加载此图</text></g></svg>`
  const src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
  placeholderSources.set(src, url.href)
  return src
}
export function previewImage(source, alt = '') {
  const preview = imagePreviewURL(source)
  if (!preview) return ''
  if (preview.startsWith('data:')) return preview
  if (preview.startsWith('blob:')) return preview
  const url = new URL(preview)
  if (url.protocol === 'https:' || url.protocol === 'http:') {
    if (!allRemote && !allowed.has(url.href)) {
      if (!blocked.has(url.href)) {
        blocked.add(url.href)
        publishBlocked()
      }
      return placeholder(url, alt)
    }
    const remote = new URL('myeditor-resource://document/remote')
    remote.searchParams.set('path', url.href)
    remote.searchParams.set('revision', runtime.revision)
    return remote.href
  }
  url.searchParams.set('base', resourceBase)
  url.searchParams.set('revision', runtime.revision)
  return url.href
}
export function markPreview(image) {
  const target = placeholderSources.get(image.getAttribute('src'))
  if (target) {
    image.dataset.blockedRemoteSrc = target
    if (image.alt) {
      const src = placeholder(new URL(target), image.alt)
      if (src !== image.getAttribute('src')) image.src = src
    }
  } else {
    delete image.dataset.blockedRemoteSrc
  }
}
export async function allowImage(image) {
  const target = image.dataset.blockedRemoteSrc
  if (!target || !runtime.readOnly) return
  const token = runtime.loadToken
  await imageAccess('allow', { url: target })
  if (runtime.loadToken !== token) return
  allowed.add(target)
  blocked.delete(target)
  publishBlocked()
  notify()
}
