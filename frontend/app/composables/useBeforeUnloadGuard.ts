/** The dirty checks of the mounted guards. */
const mountedGuards = new Set<() => boolean>()

/** Set once the user confirmed leaving in the app's own prompt; a page show resets it. */
let leaveConfirmed = false

/** Whether a mounted guard would ask the browser to confirm leaving the page. */
export function hasDirtyBeforeUnloadGuards(): boolean {
  return [...mountedGuards].some(isDirty => isDirty())
}

/**
 * Lets the next unload go without the browser's "unsaved changes" prompt.
 *
 * For a navigation the user already confirmed in an app prompt, e.g. a logout
 * that deletes unsaved edits. A page restored from the back/forward cache asks
 * again.
 */
export function skipBeforeUnloadGuards(): void {
  leaveConfirmed = true
  window.addEventListener('pageshow', () => {
    leaveConfirmed = false
  }, { once: true })
}

/**
 * Show the browser's standard "unsaved changes" prompt on close / navigation
 * while `isDirty` is true. Auto-registers on mount, unregisters on unmount.
 */
export function useBeforeUnloadGuard(isDirty: MaybeRefOrGetter<boolean>): void {
  /** Reads the dirty state. */
  const dirty = () => toValue(isDirty)
  /** Asks the browser to confirm the unload while dirty. */
  const handler = (e: BeforeUnloadEvent) => {
    if (!leaveConfirmed && dirty()) {
      e.preventDefault()
      e.returnValue = ''
    }
  }
  onMounted(() => {
    mountedGuards.add(dirty)
    window.addEventListener('beforeunload', handler)
  })
  onBeforeUnmount(() => {
    mountedGuards.delete(dirty)
    window.removeEventListener('beforeunload', handler)
  })
}
