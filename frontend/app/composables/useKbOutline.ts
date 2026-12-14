import { shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import type { KbSpaceDetail } from '#shared/utils/kb-spaces'
import {
  moveNode,
  spaceTrees,
  trailToPath,
  treeOfPath,
  type KbSpaceNavigation,
  type KbSpaceTree,
  type KbTreeNode,
  type Outline,
  type OutlineDrop,
} from '#shared/utils/kb-outline'

/** The space a page names as its own, for the path the page is served at. */
export interface PageSpace {
  path: string
  slug: string | null
}

const PAGE_SPACE_KEY = 'okb-page-space'

// The space shown last. Client only: the payload carries no second copy.
const shown = shallowRef<KbSpaceDetail | null>(null)

/**
 * The slug of the space a route is in.
 *
 * - The first segment on a space's own screens (`/<space>/-/members`).
 * - The page's own space, where the page named it for this path.
 * - Else the first path segment, page aliases nesting under their space's,
 *   when it is one of the listed spaces; an empty list checks nothing.
 * - Else the space the last page named, when that page's path shares the
 *   route's first segment: pages under a prefix that is not a space slug keep
 *   their space while the next page loads.
 * - None off the page and space routes.
 */
export function spaceSlugOf(
  route: { name?: unknown, path: string },
  pageSpace: PageSpace | null | undefined,
  listed: Array<{ slug: string }> = [],
): string | null {
  if (route.name === 'space-members') return firstSegment(route.path)
  if (route.name !== 'slug') return null
  if (pageSpace?.path === route.path) return pageSpace.slug
  const segment = firstSegment(route.path)
  if (!segment || !listed.length || listed.some(space => space.slug === segment)) return segment
  if (pageSpace && firstSegment(pageSpace.path) === segment) return pageSpace.slug
  return null
}

/** The first segment of a path, or null for the root. */
function firstSegment(path: string): string | null {
  return path.split('/')[1] || null
}

/**
 * The space the page in view names as its own.
 *
 * A page sets it; it corrects the first-segment guess of {@link spaceSlugOf},
 * e.g. for a page with a hand-set alias.
 */
export function usePageSpace() {
  return useState<PageSpace | null>(PAGE_SPACE_KEY, () => null)
}

/**
 * The slug of the space the router's route is in; see {@link spaceSlugOf}.
 *
 * The router's route, not the page's: every component switches the space read
 * at once, and a page left on a deleted or renamed path re-reads the new one.
 */
export function useSpaceSlug() {
  const route = useRouter().currentRoute
  const pageSpace = usePageSpace()
  const { spaces } = useSpaces()
  return computed(() => spaceSlugOf(route.value, pageSpace.value, spaces.value))
}

/**
 * One space in full: roster, page tree, settings; null for a slug of no space
 * the session may read.
 *
 * Keyed per slug and shared like the shell's other reads ({@link SHARED_READ}),
 * so the sidebar, the space page and the editor make one request per render
 * and per space switch.
 * "No space" is an answer, not an error, so it is shared the same way. An
 * empty slug fetches nothing.
 */
export function useSpaceDetail(slug: MaybeRefOrGetter<string | null | undefined>) {
  // The read is the session's own, so it goes out under the caller's cookie on
  // the server pass as well.
  const requestFetch = useRequestFetch()
  return useAsyncData<KbSpaceDetail | null>(
    () => `okb-space-${toValue(slug) ?? ''}`,
    async () => {
      try {
        return await requestFetch<KbSpaceDetail>(`/api/spaces/${encodeURIComponent(toValue(slug) ?? '')}`)
      }
      catch (error) {
        if (isNoSpaceAnswer(error)) return null
        throw error
      }
    },
    // Every chrome component reads it, and all switch key together: on the
    // client too they join one read. A refresh after a write cancels instead
    // (`useSpaceNavigation`).
    { ...SHARED_READ, dedupe: 'defer', enabled: () => !!toValue(slug), default: () => null },
  )
}

/** Whether a failed space read means there is no space the session may read. */
function isNoSpaceAnswer(error: unknown): boolean {
  const status = (error as { statusCode?: number })?.statusCode
  return status === 401 || status === 403 || status === 404
}

/**
 * The space in context: the route's, or the one shown last while it loads.
 *
 * @param slug The slug of the route's space, see {@link spaceSlugOf}.
 * @param data The read of that space, once answered.
 * @param status The status of that read.
 * @param shown The space shown last.
 */
export function spaceInContext(
  slug: string | null,
  data: KbSpaceDetail | null | undefined,
  status: string,
  shown: KbSpaceDetail | null,
): KbSpaceDetail | null {
  if (!slug) return null
  if (data) return data
  return status === 'pending' || status === 'idle' ? shown : null
}

/**
 * The space the route is in, with its page tree — one space at a time.
 *
 * While the space of a new route loads, the space shown last stays in context,
 * so the tree and the switcher do not flash empty. Home and search have no
 * space in context; nor has a path of no readable space.
 */
export function useSpaceNavigation() {
  const slug = useSpaceSlug()
  const { data, status, refresh } = useSpaceDetail(slug)
  if (import.meta.client) {
    watch(data, (value) => {
      if (value) shown.value = value
    }, { immediate: true })
  }

  const space = computed(() => spaceInContext(slug.value, data.value, status.value, shown.value))

  /** Re-reads the space, e.g. after a write changed its tree; never joins an older read. */
  async function refreshSpace(): Promise<void> {
    await refresh({ dedupe: 'cancel' })
  }

  return { space, refresh: refreshSpace }
}

/**
 * The navigation of the space in context, as one reactive value.
 *
 * The sidebar tree and the breadcrumb trail are the two renderers of it and
 * cannot drift: both are computed from the same `trees`, so a drag repaints
 * both in the same tick — including the trail of the page being read or
 * edited.
 *
 * The tree is the space in context's ({@link useSpaceNavigation}), read once
 * under its key. The optimistic overrides live in `useState`, which is
 * per-request on the server and a singleton on the client.
 */
export function useKbOutline() {
  const { space: detail, refresh } = useSpaceNavigation()
  const { spaces } = useSpaces()

  // A confirmed or in-flight drag, keyed by space UUID. Held apart from the
  // fetched value so a later refresh of the tree cannot resurrect the
  // pre-drag tree while the PATCH is still in the air.
  const overrides = useState<Record<string, Outline>>('kb-outline-overrides', () => ({}))

  // Access comes from the space list, so the space read is shared by every
  // caller of the same level in the space.
  const navigation = computed<KbSpaceNavigation | null>(() => {
    if (!detail.value) return null
    const listed = spaces.value.find(space => space.id === detail.value!.id)
    return { ...detail.value, canManage: listed?.canManage, canWrite: listed?.canWrite }
  })

  const trees = computed<KbSpaceTree[]>(() => (
    navigation.value ? spaceTrees([navigation.value], overrides.value) : []
  ))

  const { t } = useI18n()
  const toast = useToast()

  // Per space: the tail of its write chain, and the ticket of its newest move.
  // Every write names the tree it replaces, so two in flight at once would have
  // the second refused as stale against a tree the first has not stored yet.
  // Hence one write in the air per space, in gesture order; the ticket is how a
  // settled write tells whether a newer move already replaced what it would
  // paint.
  const chains = new Map<string, { queue: Promise<void>, ticket: number }>()

  /**
   * Persists a move, showing it immediately and repainting if it is refused —
   * a 403 from a session that may not restructure, a 409 from a drag that lost
   * a race, or a 422 from the field constraint.
   *
   * A refusal drops the optimistic tree and re-reads the tree, so what the
   * user is left looking at is what Drupal holds. That matters most for the
   * lost race: the pre-drag tree is itself out of date by then, and putting it
   * back would hide somebody else's reorganisation rather than show it.
   */
  async function move(space: KbSpaceTree, id: string, drop: OutlineDrop): Promise<void> {
    const spaceId = space.space.id
    const slug = space.slug
    const next = moveNode(space.outline, id, drop)
    if (next === space.outline) return

    const chain = chains.get(spaceId)
    const ticket = (chain?.ticket ?? 0) + 1
    const newest = () => chains.get(spaceId)?.ticket === ticket
    const paint = (outline: Outline | undefined): void => {
      const painted = { ...overrides.value }
      if (outline) painted[spaceId] = outline
      else delete painted[spaceId]
      overrides.value = painted
    }

    paint(next)
    const queue = (chain?.queue ?? Promise.resolve()).then(async () => {
      try {
        const result = await csrfFetch<{ outline: Outline }>(`/api/spaces/${slug}/outline`, {
          method: 'PATCH',
          body: { outline: next, expect: space.stored },
        })
        if (newest()) paint(result.outline)
      }
      catch (error) {
        console.error('[kb-outline] move rejected:', error)
        toast.add({
          title: t('session.outline.notMoved'),
          description: t('session.outline.notMovedDescription'),
          icon: 'i-lucide-triangle-alert',
          color: 'error',
        })
        if (!newest()) return
        paint(undefined)
        await refresh()
      }
    })
    chains.set(spaceId, { queue, ticket })
    await queue
  }

  /**
   * The ancestor chain of a page, root first, the page last.
   *
   * Empty for a page no tree holds.
   */
  function trailFor(path: string): { space: KbSpaceTree | null, nodes: KbTreeNode[] } {
    const space = treeOfPath(trees.value, path)
    return space ? { space, nodes: trailToPath(space.tree, path) } : { space: null, nodes: [] }
  }

  return { trees, move, trailFor, refresh }
}
