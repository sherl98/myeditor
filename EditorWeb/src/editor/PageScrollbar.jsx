import React, { useLayoutEffect, useRef } from 'react'
import { runtime } from '../bridge/engineBridge.js'
import { addWheelDelta, cancelWheel } from './scrolling.js'

function smoothDocumentWheel(event) {
  // WebKit reports both mice and trackpads in pixels. AppKit supplies the
  // device-kind transition without intercepting or forwarding individual ticks.
  const byLine = event.deltaMode === WheelEvent.DOM_DELTA_LINE
  const mousePixels =
    event.deltaMode === WheelEvent.DOM_DELTA_PIXEL &&
    event.isTrusted &&
    window.myEditorDiscreteWheel
  if (
    !runtime.readOnly ||
    runtime.showsSource ||
    runtime.fallback ||
    !runtime.loaded ||
    event.defaultPrevented ||
    !event.cancelable ||
    !(byLine || mousePixels) ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.altKey ||
    event.deltaX ||
    !event.deltaY ||
    matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    cancelWheel()
    return
  }
  for (const node of event.composedPath()) {
    if (node === document.body) break
    if (!(node instanceof Element)) continue
    if (
      node.matches('dialog, [popover]') ||
      (node.scrollHeight > node.clientHeight &&
        /auto|scroll/.test(getComputedStyle(node).overflowY) &&
        (event.deltaY < 0
          ? node.scrollTop > 0
          : node.scrollTop + node.clientHeight < node.scrollHeight - 1))
    ) {
      cancelWheel()
      return
    }
  }
  event.preventDefault()
  addWheelDelta(event.deltaY * (byLine ? 20 : 1))
}

export function PageScrollbar() {
  const rail = useRef(null)
  useLayoutEffect(() => {
    const track = rail.current
    const thumb = track.firstElementChild
    const controller = new AbortController()
    const options = { signal: controller.signal }
    let timer
    let grab = null
    let range = 0
    let travel = 0

    function measure() {
      const height = document.documentElement.clientHeight
      range = Math.max(0, document.scrollingElement.scrollHeight - height)
      track.hidden = !range
      if (!range) return
      const length = Math.min(height, Math.max(28, (height * height) / (height + range)))
      travel = height - length
      const progress = Math.max(0, Math.min(1, scrollY / range))
      thumb.style.height = length + 'px'
      thumb.style.transform = 'translateY(' + progress * travel + 'px)'
      track.setAttribute('aria-valuenow', Math.round(progress * 100))
    }
    function wake() {
      clearTimeout(timer)
      track.classList.add('awake')
      timer = setTimeout(() => track.classList.remove('awake'), 800)
    }
    function move(y) {
      if (travel > 0) window.scrollTo(0, ((y - grab) / travel) * range)
    }
    track.addEventListener(
      'pointerdown',
      (event) => {
        if (event.button !== 0 || !event.isPrimary) return
        event.preventDefault()
        cancelWheel()
        const rect = thumb.getBoundingClientRect()
        grab =
          event.clientY >= rect.top && event.clientY <= rect.bottom
            ? event.clientY - rect.top
            : rect.height / 2
        track.setPointerCapture(event.pointerId)
        track.classList.add('dragging')
        move(event.clientY)
      },
      options,
    )
    track.addEventListener(
      'pointermove',
      (event) => {
        if (track.hasPointerCapture(event.pointerId)) move(event.clientY)
      },
      options,
    )
    track.addEventListener(
      'lostpointercapture',
      () => {
        grab = null
        track.classList.remove('dragging')
        wake()
      },
      options,
    )
    track.addEventListener('pointerleave', wake, options)
    track.addEventListener(
      'keydown',
      (event) => {
        const target = {
          ArrowUp: scrollY - 40,
          ArrowDown: scrollY + 40,
          PageUp: scrollY - innerHeight,
          PageDown: scrollY + innerHeight,
          Home: 0,
          End: range,
        }[event.key]
        if (target === undefined) return
        event.preventDefault()
        window.scrollTo(0, target)
      },
      options,
    )
    window.addEventListener('wheel', smoothDocumentWheel, { ...options, passive: false })
    window.addEventListener(
      'scroll',
      () => {
        measure()
        wake()
      },
      { ...options, passive: true },
    )
    window.addEventListener('resize', measure, options)
    const observer = new ResizeObserver(measure)
    observer.observe(document.body)
    measure()
    return () => {
      controller.abort()
      observer.disconnect()
      clearTimeout(timer)
    }
  }, [])
  return (
    <div
      ref={rail}
      hidden
      className="page-scrollbar"
      role="scrollbar"
      tabIndex={0}
      aria-label="文档滚动位置"
      aria-orientation="vertical"
      aria-controls="document-stage"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={0}
    >
      <span />
    </div>
  )
}
