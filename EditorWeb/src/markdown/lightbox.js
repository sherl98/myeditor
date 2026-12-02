import { imageAccess } from './readingImages.js'

export function showLightbox(source) {
  document.querySelector('.reading-lightbox')?.close()
  const svg = source.matches('svg')
  const intrinsicWidth = svg ? source.viewBox.baseVal.width : source.naturalWidth
  const intrinsicHeight = svg ? source.viewBox.baseVal.height : source.naturalHeight
  const dialog = document.createElement('dialog')
  dialog.className = 'reading-lightbox'
  dialog.setAttribute('aria-label', svg ? 'Mermaid 图表' : source.alt || '图片')
  dialog.setAttribute('closedby', 'any')
  const stage = document.createElement('div')
  stage.className = 'lightbox-stage'
  // Keep diagram CSS, text, arrows and ID references scoped to the image.
  const content = document.createElement('img')
  const markup = svg ? new XMLSerializer().serializeToString(source) : null
  content.alt = svg ? 'Mermaid 图表' : source.alt
  content.src = svg ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(markup) : source.src
  content.draggable = false
  stage.append(content)
  const toolbar = document.createElement('div')
  toolbar.className = 'lightbox-tools'
  function button(label, action) {
    const item = document.createElement('button')
    item.type = 'button'
    item.textContent = label
    item.addEventListener('click', action)
    toolbar.append(item)
    return item
  }
  let scale,
    x = 0,
    y = 0
  function apply() {
    content.style.width = Math.max(1, intrinsicWidth * scale) + 'px'
    content.style.height = Math.max(1, intrinsicHeight * scale) + 'px'
    content.style.translate = `calc(-50% + ${x}px) calc(-50% + ${y}px)`
  }
  function fit() {
    x = y = 0
    scale = Math.min(1, (innerWidth - 40) / intrinsicWidth, (innerHeight - 90) / intrinsicHeight)
    apply()
  }
  function actual() {
    scale = 1
    x = y = 0
    apply()
  }
  stage.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault()
      const next = Math.max(0.5, Math.min(5, scale * Math.exp(-event.deltaY * 0.006)))
      const px = event.clientX - stage.clientWidth / 2,
        py = event.clientY - stage.clientHeight / 2
      x = px - ((px - x) * next) / scale
      y = py - ((py - y) * next) / scale
      scale = next
      apply()
    },
    { passive: false },
  )
  let drag
  stage.addEventListener('pointerdown', (event) => {
    drag = { x, y, px: event.clientX, py: event.clientY, onImage: event.target === content }
    stage.setPointerCapture(event.pointerId)
  })
  stage.addEventListener('pointermove', (event) => {
    if (!drag) return
    x = drag.x + event.clientX - drag.px
    y = drag.y + event.clientY - drag.py
    apply()
  })
  stage.addEventListener('pointerup', (event) => {
    if (drag && !drag.onImage && Math.hypot(event.clientX - drag.px, event.clientY - drag.py) < 4)
      dialog.close()
    drag = null
  })
  stage.addEventListener('pointercancel', () => {
    drag = null
  })
  stage.addEventListener('dblclick', () => (scale === 1 ? fit() : actual()))
  button('适应窗口', fit)
  button('1:1', actual)
  const copy = button('复制图片', async () => {
    try {
      if (source.src?.startsWith('myeditor-resource:')) {
        await imageAccess('copy', { src: source.src })
      } else {
        await content.decode()
        const canvas = document.createElement('canvas')
        const factor = Math.min(svg ? 2 : 1, 8192 / Math.max(intrinsicWidth, intrinsicHeight))
        canvas.width = Math.max(1, Math.round(intrinsicWidth * factor))
        canvas.height = Math.max(1, Math.round(intrinsicHeight * factor))
        canvas.getContext('2d').drawImage(content, 0, 0, canvas.width, canvas.height)
        try {
          const data = canvas.toDataURL('image/png').split(',')[1]
          await imageAccess('copyPNG', { data })
        } catch (error) {
          // WebKit restricts canvas pixel reads of SVGs containing foreignObject.
          if (!svg) throw error
          fit()
          await new Promise(requestAnimationFrame)
          const rect = content.getBoundingClientRect()
          await imageAccess('copySnapshot', {
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
            outputWidth: canvas.width,
          })
        }
      }
      copy.textContent = '已复制'
    } catch {
      copy.textContent = '复制失败'
    }
    setTimeout(() => {
      copy.textContent = '复制图片'
    }, 1500)
  })
  if (svg)
    button('复制 SVG 源码', async (event) => {
      const item = event.currentTarget
      try {
        await imageAccess('copyText', { text: markup })
        item.textContent = '已复制'
      } catch {
        item.textContent = '复制失败'
      }
      setTimeout(() => {
        item.textContent = '复制 SVG 源码'
      }, 1500)
    })
  button('关闭', () => dialog.close()).autofocus = true
  dialog.append(stage, toolbar)
  dialog.addEventListener(
    'close',
    () => {
      window.removeEventListener('resize', fit)
      dialog.remove()
    },
    { once: true },
  )
  document.body.append(dialog)
  dialog.showModal()
  fit()
  window.addEventListener('resize', fit)
}
