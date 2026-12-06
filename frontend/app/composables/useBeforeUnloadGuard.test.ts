// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createApp, defineComponent, h, onBeforeUnmount, onMounted, ref, toValue } from 'vue'
import { hasDirtyBeforeUnloadGuards, skipBeforeUnloadGuards, useBeforeUnloadGuard } from './useBeforeUnloadGuard'

/** Mounts a component holding one guard; returns its unmount. */
function mountGuard(isDirty: () => boolean): () => void {
  const app = createApp(defineComponent({
    setup() {
      useBeforeUnloadGuard(isDirty)
      return () => h('div')
    },
  }))
  app.mount(document.createElement('div'))
  return () => app.unmount()
}

/** Whether leaving the page now would ask the browser to confirm. */
function confirmsUnload(): boolean {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

describe('useBeforeUnloadGuard', () => {
  const unmounts: Array<() => void> = []

  beforeEach(() => {
    vi.stubGlobal('onMounted', onMounted)
    vi.stubGlobal('onBeforeUnmount', onBeforeUnmount)
    vi.stubGlobal('toValue', toValue)
  })

  afterEach(() => {
    unmounts.splice(0).forEach(unmount => unmount())
    window.dispatchEvent(new Event('pageshow'))
    vi.unstubAllGlobals()
  })

  it('tells whether a mounted guard is dirty', () => {
    const dirty = ref(false)
    const unmount = mountGuard(() => dirty.value)
    expect(hasDirtyBeforeUnloadGuards()).toBe(false)
    dirty.value = true
    expect(hasDirtyBeforeUnloadGuards()).toBe(true)
    unmount()
    expect(hasDirtyBeforeUnloadGuards()).toBe(false)
  })

  it('skips the prompt after a confirmed leave until the page shows again', () => {
    unmounts.push(mountGuard(() => true))
    expect(confirmsUnload()).toBe(true)
    skipBeforeUnloadGuards()
    expect(confirmsUnload()).toBe(false)
    window.dispatchEvent(new Event('pageshow'))
    expect(confirmsUnload()).toBe(true)
  })
})
