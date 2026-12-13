<script setup lang="ts">
import type { DropdownMenuItem } from '@nuxt/ui'
// Explicit, not auto-imported: the component's vitest suite renders it outside
// a Nuxt app.
import { computed, nextTick, ref } from 'vue'
import { okfBundleHref, okfMarkdownHref, openKbMarkdownHref, pageExportFileName } from '#shared/utils/export-name'
import { treeHasPublishedPage } from '#shared/utils/kb-outline'

/**
 * The page's own action menu — actions about the page rather than about its
 * text. One menu holds them all, so the navbar never grows a second kebab.
 *
 * Read and edit mode offer the same entries, except:
 * - View as Markdown, Export and Print… act on the published page, not on the
 *   working copy the editor shows, so they are read-only.
 * - Revert unsaved changes acts on a live editing session and is edit-only.
 * Every other entry is gated on its own signal.
 *
 * Move and Delete carry separate signals because they are separate Drupal
 * permissions: under editorial moderation an editor who may update a page
 * is not necessarily allowed to remove it. The signals only decide what is
 * worth offering; the server route enforces. Delete is irreversible from the
 * frontend, so it confirms in a dialog that names the page.
 *
 * The delete request goes to `DELETE /api/node/<nid>`, which settles the collab
 * session before deleting — see server/api/node/[id].delete.ts. It therefore
 * waits for a live editing session to be stood down, not just for a row to
 * disappear, which is what the confirm button's loading state covers.
 *
 * Leaving the page is the parent's call (it owns the editor session), so a
 * successful delete emits `deleted` rather than navigating.
 *
 * Where the page currently lives is fetched when the menu opens, not with the
 * page: the read view does not otherwise need it, and paying for it on every
 * page view would slow down the common case that never opens this menu.
 */
const props = defineProps<{
  nid: number
  title: string
  /** Drupal would let this session move the page to another space. */
  canMove?: boolean
  /** Drupal grants this session the delete. */
  canDelete?: boolean
  /** Editing: drop the entries about the published content, add the one that
   *  needs a live document, and collapse the trigger to a plain kebab. The
   *  read view keeps the labelled "More" button. */
  edit?: boolean
  /** Unsaved collab changes exist — enables "Revert unsaved changes". */
  dirty?: boolean
  /** The page's revisions page, when this session may follow it. */
  historyHref?: string | null
  /** The page's raw-markdown endpoint. */
  markdownHref?: string
}>()
const emit = defineEmits<{ (e: 'deleted'): void, (e: 'revert'): void }>()

const toast = useToast()
const { refresh: refreshSpaceTree, trailFor } = useKbOutline()
// The page's path on the site, from its `/api/kb/<path>.md` address.
const pagePath = computed(() => props.markdownHref?.replace(/^\/api\/kb/, '').replace(/\.md$/, '') ?? '')
// Published subpages only: drafts stay out of the bundle.
const hasSubpages = computed(() => treeHasPublishedPage(trailFor(pagePath.value).nodes.at(-1)?.children ?? [], node => node.page.draft))
const moveOpen = ref(false)
const confirmOpen = ref(false)
const revertOpen = ref(false)
const deleting = ref(false)
const current = ref<{ id: string, name: string } | null>(null)

async function loadCurrentSpace() {
  if (current.value || !props.canMove) return
  try {
    const page = await $fetch<{ space: { id: string, name: string } | null }>(
      `/api/node/${props.nid}?version=default`,
    )
    current.value = page.space
  }
  catch (err) {
    // Not knowing the current space only costs the dialog its "this page is in
    // X" line and the exclusion of X from the picker — the move itself works.
    console.error('[page-menu] current space lookup failed:', err)
  }
}

/**
 * Prints the page as a print render: the markup changes first, then the
 * browser prints. A browser that copies the page on `window.print()` misses a
 * change made on `beforeprint`.
 */
async function printPage(): Promise<void> {
  setBrowserPrintRender(true)
  await nextTick()
  window.print()
  setBrowserPrintRender(false)
}

const items = computed<DropdownMenuItem[][]>(() => {
  const groups: DropdownMenuItem[][] = []
  // What the reader can do with the document.
  const docGroup: DropdownMenuItem[] = []
  // Always offered, disabled when there is nothing behind it: an entry that
  // vanishes reads as a broken page, a greyed one states that this page has
  // no revisions this session may open.
  docGroup.push({
    label: 'Versions',
    icon: 'i-lucide-history',
    to: props.historyHref ?? undefined,
    disabled: !props.historyHref,
  })
  if (!props.edit && props.markdownHref) {
    docGroup.push({
      label: 'View as Markdown',
      icon: 'i-lucide-file-code-2',
      to: okfMarkdownHref(props.markdownHref),
      target: '_blank',
    })
    docGroup.push({
      label: 'Export',
      icon: 'i-lucide-download',
      children: [
        {
          label: 'Markdown (OKF)',
          description: 'Open Knowledge Format.',
          icon: 'i-lucide-file-text',
          to: okfMarkdownHref(props.markdownHref),
          // The routes answer inline; the attribute makes it a file.
          download: pageExportFileName(props.markdownHref.replace(/\.md$/, ''), 'md'),
          external: true,
        },
        {
          label: 'Markdown (OKF+Blocks)',
          description: 'With OpenKB block IDs.',
          icon: 'i-lucide-file-code-2',
          to: openKbMarkdownHref(props.markdownHref),
          download: pageExportFileName(props.markdownHref.replace(/\.md$/, ''), 'openkb.md'),
          external: true,
        },
        // Only where there are subpages: without them it is the OKF entry above.
        ...(hasSubpages.value
          ? [{
              label: 'Markdown bundle (OKF, ZIP)',
              description: 'With all subpages, in the Open Knowledge Format: an open format for other tools and AI agents',
              icon: 'i-lucide-file-archive',
              // Answered as an attachment by the route.
              to: okfBundleHref(props.markdownHref),
              external: true,
            }]
          : []),
        {
          label: 'HTML',
          description: 'A standalone web page',
          icon: 'i-lucide-file-code',
          // Answered as an attachment by the route.
          to: props.markdownHref.replace(/\.md$/, '.html'),
          external: true,
        },
      ],
    })
  }
  if (!props.edit) {
    docGroup.push({
      label: 'Print…',
      icon: 'i-lucide-printer',
      onSelect: printPage,
    })
  }
  groups.push(docGroup)
  // What the editor understands when typed, and which keys it answers to. In
  // both modes, because the shortcuts are worth reading before editing starts.
  groups.push([{
    label: 'Shortcuts',
    icon: 'i-lucide-keyboard',
    to: '/help/shortcuts',
  }])
  // Discarding the live draft needs one to exist.
  if (props.edit && props.dirty) {
    groups.push([{
      label: 'Revert unsaved changes',
      icon: 'i-lucide-undo-2',
      color: 'error' as const,
      onSelect: () => { revertOpen.value = true },
    }])
  }
  const pageGroup: DropdownMenuItem[] = []
  if (props.canMove) {
    pageGroup.push({
      label: 'Move to space…',
      icon: 'i-lucide-folder-input',
      onSelect: () => { moveOpen.value = true },
    })
  }
  if (props.canDelete) {
    pageGroup.push({
      label: 'Delete page…',
      icon: 'i-lucide-trash-2',
      color: 'error' as const,
      onSelect: () => { confirmOpen.value = true },
    })
  }
  if (pageGroup.length) groups.push(pageGroup)
  return groups
})

/**
 * Re-reads every keyed read: the listings (sidebar, space landing, home) show a
 * move only once those are fetched again. The space tree re-reads on its own,
 * as a shared read would join one started before the move.
 */
async function onMoved() {
  await Promise.all([refreshNuxtData(), refreshSpaceTree()])
}

function confirmRevert() {
  revertOpen.value = false
  emit('revert')
}

async function confirmDelete() {
  if (deleting.value) return
  deleting.value = true
  try {
    await csrfFetch(`/api/node/${props.nid}`, { method: 'DELETE' })
    confirmOpen.value = false
    emit('deleted')
    toast.add({
      title: 'Page deleted',
      description: `“${props.title}” has been moved to the trash.`,
      icon: 'i-lucide-trash-2',
    })
  }
  catch (err: unknown) {
    const e = err as { statusCode?: number, statusMessage?: string }
    toast.add({
      title: 'Delete failed',
      description: e?.statusCode === 403
        ? 'You do not have permission to delete this page.'
        : (e?.statusMessage ?? 'The page could not be deleted. Please try again.'),
      icon: 'i-lucide-triangle-alert',
      color: 'error',
    })
  }
  finally {
    deleting.value = false
  }
}
</script>

<template>
  <UDropdownMenu
    :items="items"
    :content="{ align: 'end', side: 'bottom' }"
    @update:open="open => open && loadCurrentSpace()"
  >
    <!-- Read view: bordered with a chevron and a "More" label — a ghost square
         kebab reads as decoration, not a control. Edit mode: a plain kebab in
         the fixed right cluster, where the row is already dense and the icon is
         the honest fit. -->
    <UButton
      color="neutral"
      :variant="edit ? 'ghost' : 'outline'"
      size="sm"
      icon="i-lucide-ellipsis"
      :trailing-icon="edit ? undefined : 'i-lucide-chevron-down'"
      aria-label="More actions"
      data-testid="page-menu"
    >
      <span v-if="!edit" class="hidden sm:inline">More</span>
    </UButton>
  </UDropdownMenu>

  <SpaceMoveDialog
    v-if="canMove"
    v-model:open="moveOpen"
    :nid="props.nid"
    :current="current"
    @moved="onMoved"
  />

  <UModal
    v-model:open="confirmOpen"
    title="Delete this page?"
    :description="`“${title}” moves to the trash and stops being readable. An administrator can restore it, with its revision history, until it is purged.`"
    :dismissible="!deleting"
  >
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton
          color="neutral"
          variant="ghost"
          :disabled="deleting"
          @click="confirmOpen = false"
        >
          Cancel
        </UButton>
        <UButton
          color="error"
          icon="i-lucide-trash-2"
          data-test="page-delete-confirm"
          :loading="deleting"
          @click="confirmDelete"
        >
          Delete page
        </UButton>
      </div>
    </template>
  </UModal>

  <!-- Reverting drops the live draft back to the last saved revision. It is
       destructive to unsaved work, so it confirms; the copy states what is
       lost and what is kept. -->
  <UModal
    v-if="edit"
    v-model:open="revertOpen"
    title="Revert unsaved changes?"
    description="The edits made since the last save are discarded and the document goes back to what is in history. Saved revisions are untouched."
  >
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton
          color="neutral"
          variant="ghost"
          data-testid="page-menu-revert-cancel"
          @click="revertOpen = false"
        >
          Cancel
        </UButton>
        <UButton
          color="error"
          icon="i-lucide-undo-2"
          data-testid="page-menu-revert-confirm"
          @click="confirmRevert"
        >
          Discard changes
        </UButton>
      </div>
    </template>
  </UModal>
</template>
