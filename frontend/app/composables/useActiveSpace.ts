/**
 * The space the reader is in, as the route names it.
 *
 * On a read page it is that page's space, as Drupal resolves the page's path —
 * a page's own space, not whatever its first path segment reads like. On a
 * space landing it is that space. Everywhere else — home, search — no single
 * space is in context, and both readers of this say so rather than pretending
 * one is.
 *
 * The sidebar's switcher and the chat's retrieval scope have to agree on which
 * space that is, so they ask here.
 */
export function useActiveSpace() {
  const { space } = useSpaceNavigation()
  const slug = computed<string | null>(() => space.value?.slug ?? null)
  return { slug, space }
}
