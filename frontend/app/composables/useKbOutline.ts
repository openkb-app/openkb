import {
  moveNode,
  spaceTrees,
  trailToPath,
  treeOfPath,
  type KbNavNode,
  type KbSpaceNavigation,
  type KbSpaceTree,
  type KbTreeNode,
  type Outline,
  type OutlineDrop,
} from '#shared/utils/kb-outline'

/** The loaded space tree, and the path it was asked for. */
export interface LoadedNavigation {
  path: string
  space: KbSpaceNavigation | null
}

const NAVIGATION_KEY = 'okb-space-outline'
const PENDING_KEY = 'okb-space-outline-pending'

/** Whether a page at `path` is in the tree. */
function treeHoldsPath(nodes: KbNavNode[], path: string): boolean {
  return nodes.some(node => node.path === path || treeHoldsPath(node.children, path))
}

/**
 * Whether the loaded answer covers `path`.
 *
 * Covered: the path it was asked for, the space's own path, or one of its pages.
 */
export function navigationCovers(
  loaded: LoadedNavigation | null | undefined,
  path: string,
): boolean {
  if (!loaded) return false
  if (loaded.path === path) return true
  if (!loaded.space) return false
  return path === `/${loaded.space.slug}` || treeHoldsPath(loaded.space.tree, path)
}

/**
 * Asks Drupal for the space of `question`, with its page tree.
 *
 * - Only the newest question's answer is kept.
 * - A failed read keeps the loaded tree.
 * - With `keepSpace`, an answer of no space keeps the loaded tree as well.
 */
async function askSpaceNavigation(question: string, keepSpace: boolean): Promise<void> {
  const loaded = useState<LoadedNavigation | null>(NAVIGATION_KEY, () => null)
  const pending = useState<string | null>(PENDING_KEY, () => null)
  // The read is the session's own, so it goes out under the caller's cookie on
  // the server pass as well.
  const requestFetch = useRequestFetch()
  pending.value = question
  try {
    const answer = await requestFetch<KbSpaceNavigation[]>('/api/spaces', {
      query: { outline: question },
    })
    const space = answer[0] ?? null
    if (pending.value !== question) return
    if (space || !keepSpace) {
      loaded.value = { path: question, space }
    }
  }
  catch (error) {
    console.error('[kb-outline] space navigation not loaded:', error)
  }
  finally {
    if (pending.value === question) {
      pending.value = null
    }
  }
}

/**
 * Loads the space `path` belongs to, unless the loaded space covers it.
 *
 * - Called by the route middleware on every page or space route.
 * - A covered path drops the answer of a switch still in flight; a re-read of
 *   the loaded space stays.
 */
export async function loadSpaceNavigation(path: string): Promise<void> {
  const loaded = useState<LoadedNavigation | null>(NAVIGATION_KEY, () => null)
  const pending = useState<string | null>(PENDING_KEY, () => null)
  if (navigationCovers(loaded.value, path)) {
    if (pending.value && !navigationCovers(loaded.value, pending.value)) {
      pending.value = null
    }
    return
  }
  await askSpaceNavigation(path, false)
}

/**
 * Re-reads the loaded space's tree, e.g. after a write changed it.
 *
 * - Asks by the space's own path: the alias of a page may be gone.
 * - A route the answer does not hold (page moved to another space) loads the
 *   space of the route.
 * - An answer of no space for the space path drops the tree: the space is gone
 *   or no longer readable.
 * - An answer of no space for the route keeps the tree: a page gone from the
 *   space does not drop the space.
 * - Reads the router's route: the calling page's route stays on a deleted or
 *   renamed path.
 */
export async function refreshSpaceNavigation(): Promise<void> {
  const loaded = useState<LoadedNavigation | null>(NAVIGATION_KEY, () => null)
  if (loaded.value?.space) {
    await askSpaceNavigation(`/${loaded.value.space.slug}`, false)
  }
  const route = useRouter().currentRoute.value
  if (route.name === 'slug' && !navigationCovers(loaded.value, route.path)) {
    await askSpaceNavigation(route.path, true)
  }
}

/**
 * The space the route is in, with its page tree — one space at a time.
 *
 * Loaded by the `space-navigation` route middleware. While a switch to another
 * space loads, the previous space stays in context, so the tree and the
 * switcher do not flash empty. Home and search have no space in context and
 * keep the loaded tree.
 */
export function useSpaceNavigation() {
  const route = useRoute()
  const loaded = useState<LoadedNavigation | null>(NAVIGATION_KEY, () => null)
  const pending = useState<string | null>(PENDING_KEY, () => null)

  /** The space in context: the loaded one, while it covers the route or the next one loads. */
  const space = computed<KbSpaceNavigation | null>(() => {
    if (route.name !== 'slug') return null
    if (!pending.value && !navigationCovers(loaded.value, route.path)) return null
    return loaded.value?.space ?? null
  })

  return { loaded, space, refresh: refreshSpaceNavigation }
}

/**
 * The navigation of the space in context, as one reactive value.
 *
 * The sidebar tree and the breadcrumb trail are the two renderers of it and
 * cannot drift: both are computed from the same `trees`, so a drag repaints
 * both in the same tick — including the trail of the page being read or
 * edited.
 *
 * The tree is the loaded space's ({@link useSpaceNavigation}), read once under
 * its key. The optimistic overrides live in `useState`, which is per-request on
 * the server and a singleton on the client.
 */
export function useKbOutline() {
  const { loaded, refresh } = useSpaceNavigation()

  // A confirmed or in-flight drag, keyed by space UUID. Held apart from the
  // fetched value so a later refresh of the tree cannot resurrect the
  // pre-drag tree while the PATCH is still in the air.
  const overrides = useState<Record<string, Outline>>('kb-outline-overrides', () => ({}))

  const trees = computed<KbSpaceTree[]>(() => (
    loaded.value?.space ? spaceTrees([loaded.value.space], overrides.value) : []
  ))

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
          title: 'Page not moved',
          description: 'The change could not be saved. The tree has been put back.',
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

  return { trees, move, trailFor }
}
