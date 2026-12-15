import * as Y from 'yjs'
import type { Editor } from '@tiptap/core'
import Collaboration from '@tiptap/extension-collaboration'
import CollaborationCaret from '@tiptap/extension-collaboration-caret'
import { defaultSelectionBuilder, prosemirrorJSONToYDoc } from '@tiptap/y-tiptap'
import { buildEditorExtensions } from '~/editor/extensions'
import { PageFileLinks } from '~/editor/page-file-links'
import type { PageFileSource } from '~/editor/link-target'
import { pickPageAttachment, replacePageFile, selectedEmbed } from '~/editor/page-file-insert'
import { BlockIdMinter } from '~/editor/block-id-minter'
import { seedEmptyFragment } from '~/editor/seed-fragment'
import { CollabHistory } from '~/editor/collab-history'
import { NodeSelectionOverTextToCaret } from '~/editor/node-selection-over-text'
import { ReviewMarks, topLevelBlockPos } from '~/editor/review-marks'
import { reviewLabels, sidecarLookup } from '~/editor/review-model'
import { CommentMarks, commentMarginLabels } from '~/editor/comment-marks'
import { readThreads, type CommentAssignee } from '#shared/block-comments'
import { blockIdOf, type ActorNames, type ReviewStep } from '#shared/page-blocks'
import { parseMarkdownToJson, preloadMarkdownRenderer, serializeDocToMarkdown } from '#shared/comark/markdown-engine'
import {
  editorHandlers,
  historyItems,
  imageSizeItem,
  imageSizeMenu,
  insertToolbarItem,
  slashItems,
  slashItemsAtCaret,
  tableBubbleItems,
  toolbarExtendedItems,
  toolbarMarkItems,
  toolbarOverflowItems,
} from '~/editor/menu-items'
import { useDocLinkSearch } from '~/composables/useDocLinkSearch'
import { editorPageFilesKey } from '~/composables/usePageFile'
import type { WritableComputedRef } from 'vue'
import { useI18n } from 'vue-i18n'
import type { FieldValidationApi } from '~/composables/useFieldValidation'
import { TITLE_KEY, type FieldValue } from '#shared/entity-fields'
import { FALLBACK_COLOR, FALLBACK_NAME, collabColor, presenceFromStates, profileAvatarPicture, readableInkOn, samePresence, type AwarenessUser, type CeUserProfile, type PresencePeer } from '#shared/utils/presence'
import { PAGE_FILE_KEYS, fileArray, fileNameMap, hiddenFileMap } from '#shared/utils/page-files'
import { fileDownloadUrl } from '#shared/utils/files'
import { actorLabel } from '#shared/utils/attribution'

export interface Page {
  id: string
  nid: number
  path: string
  title: string
  body: string
  changed: number
  /** The current names of the accounts and agent clients the sidecar names. */
  blockMetaNames?: ActorNames
}

/** How long the open's account answer stands in for the first authentication. */
const OPEN_ANSWER_MAX_AGE_MS = 5_000

/**
 * Whether the open's account answer stands in for an authentication: only for
 * the first one, within `OPEN_ANSWER_MAX_AGE_MS` of the open, with no failed
 * authentication before it. `answeredAt` is null once the answer was used.
 */
export function openAnswerStillHolds(answeredAt: number | null, afterFailure: boolean, now: number): boolean {
  return answeredAt !== null && !afterFailure && now - answeredAt < OPEN_ANSWER_MAX_AGE_MS
}

/**
 * The collab editor session backing the read page's in-place edit mode:
 * Y.Doc + Hocuspocus provider + TipTap extensions + Drupal commit lane
 * + mention search + save + revert. Review, comments and the block menu
 * are parts of their own (useEditorReview, useEditorComments, useBlockMenu).
 *
 * Page-call shape:
 *   const { page, ... } = await useEditorSession(nid, enforcedSteps, mayModerate)
 *
 * `enforced` and `mayModerate` come from the page's moderation status, so the
 * margin chips and the drawer read the same answer.
 *
 * Every composable that registers a lifecycle hook or reads the Nuxt app runs
 * before the `await` below: Vue's current instance and Nuxt's context are gone
 * after it. Page-dependent values reach them through refs.
 */
export async function useEditorSession(
  nid: Ref<number>,
  enforced: Ref<readonly ReviewStep[]>,
  mayModerate: Ref<boolean>,
) {
  const { t } = useI18n()
  // Resolved once per locale: the menus, bubbles and decorations rebuild far
  // more often than the language changes.
  const menuTexts = computed(() => ({ slash: slashItems(t), tableBubble: tableBubbleItems(t), imageSize: imageSizeMenu(t) }))
  const reviewText = computed(() => reviewLabels(t))
  const toolbarLabels = computed(() => ({
    markReviewed: t('toolbar.markReviewed'),
    commentOnBlock: t('toolbar.commentOnBlock'),
    comment: t('toolbar.comment'),
    commentOnSelection: t('toolbar.commentOnSelection'),
    bold: t('format.bold'),
    italic: t('format.italic'),
    strikethrough: t('format.strikethrough'),
    inlineCode: t('format.inlineCode'),
    link: t('toolbar.link'),
    linkToPage: t('toolbar.linkToPage'),
    linkToPageTooltip: t('toolbar.linkToPageTooltip'),
    heading2: t('format.heading2'),
    download: t('toolbar.download'),
    replace: t('toolbar.replace'),
    delete: t('toolbar.delete'),
  }))
  // useRequestFetch: the SSR pass must carry the caller's cookie, since this
  // route serves the working copy, which anonymous reads get a 401 for.
  const requestFetch = useRequestFetch()
  const pageAsync = useAsyncData<Page | null>(
    `editor-session:${nid.value}`,
    () => requestFetch<Page | null>(`/api/node/${nid.value}`),
  )
  const page = pageAsync.data as Ref<Page | null>

  const ydoc = new Y.Doc()
  // After the editor subtree and the provider are gone.
  onUnmounted(() => ydoc.destroy())
  const initialChanged = computed(() => page.value?.changed ?? 0)

  const docName = computed(() => `node:${nid.value}`)

  // Identity peers see on carets and field indicators, derived server-side
  // from the Drupal session. /api/actor adds the uid and `via` (the agent
  // label) to /api/me. Filled in after the await, before mount.
  const meAsync = useAsyncData<{ type: string, name: string | null, uid: number | null, via: string | null }>(
    'session-actor',
    () => requestFetch('/api/actor'),
  )
  const { canViewProfiles } = useCurrentUser()
  const collabUser: AwarenessUser & { name: string, color: string } = {
    name: FALLBACK_NAME,
    color: FALLBACK_COLOR,
  }
  // The account a review would be recorded against; `null` until the await
  // and for an anonymous session.
  const signedInUid = ref<number | null>(null)

  /**
   * Who this session is, as an assignment names them — the same identity the
   * presence strip and the agent commits carry, so a thread handed to editor1's
   * Claude is that account's agent and not the person.
   */
  const me = computed<CommentAssignee | null>(() => {
    const actor = meAsync.data.value
    return actor?.uid
      ? { uid: actor.uid, name: actor.name ?? FALLBACK_NAME, via: actor.via ?? null }
      : null
  })

  // Resolved by mount, when useLiveCollab reads it.
  const localKey = computed(() => mirrorKey(nid.value, meAsync.data.value?.uid))

  let openAnswerAt: number | null = null

  /** The mirror key of the account this browser is signed in as now. */
  async function currentLocalKey(afterFailure: boolean): Promise<string | null> {
    const answeredAt = openAnswerAt
    openAnswerAt = null
    if (openAnswerStillHolds(answeredAt, afterFailure, Date.now()) && meAsync.data.value) {
      return mirrorKey(nid.value, meAsync.data.value.uid)
    }
    const actor = await requestFetch<{ uid: number | null }>('/api/actor')
    return mirrorKey(nid.value, actor.uid)
  }

  const {
    provider, liveStatus, peers, awarenessStates, synced, deleted: deletedRemotely,
    keptCopy, keptCopyBlocks, discardKeptCopy,
  } = useLiveCollab({
    ydoc,
    name: docName.value,
    localKey,
    currentLocalKey,
  })

  // Entity fields share the session Y.Doc with the body — same provider, same
  // offline mirror.
  const {
    fields: entityFields,
    seeded: fieldsSeeded,
    field: entityField,
    setField: setEntityField,
    peersByField: fieldPeers,
    focusField: focusEntityField,
  } = useEntityFields({
    ydoc,
    provider,
    user: collabUser,
  })

  // Local field edits feed the dry-run validation lane (OKB-53). Assigned
  // right below — the binding wrapper only needs it by call time.
  let validation: FieldValidationApi | null = null

  // Memoized like useEntityFields' own models: the template calls field(key)
  // inside its render, and a fresh computed per render would drop its cache.
  const touchingModels = new Map<string, WritableComputedRef<FieldValue>>()

  /**
   * The session field binding, plus a validation touch on *local* writes.
   * The unchanged-value guard mirrors setField's own, so a round-tripped
   * remote update (peer edit → ref → input → back here) neither re-broadcasts
   * nor triggers a dry run — peers validate their own edits.
   */
  function touchingField(key: string): WritableComputedRef<FieldValue> {
    let model = touchingModels.get(key)
    if (!model) {
      const inner = entityField(key)
      model = computed({
        get: () => inner.value,
        set: (value) => {
          if (JSON.stringify(inner.value ?? null) === JSON.stringify(value ?? null)) return
          inner.value = value
          validation?.touch(key)
        },
      })
      touchingModels.set(key, model)
    }
    return model
  }

  const editorPageFiles = useEditorPageFiles(ydoc, () => editorRef.value?.editor)
  provide(editorPageFilesKey, editorPageFiles)
  const frontmatter = useFrontmatterForm({
    seeded: fieldsSeeded,
    field: touchingField,
    peersByField: fieldPeers,
    focusField: focusEntityField,
  })

  const { docItems, searchDocs, docLabel, resolveTarget } = useDocLinkSearch()

  const fieldValidation = useFieldValidation({
    nid,
    model: frontmatter.model,
    values: () => ({ ...entityFields.value }),
  })
  validation = fieldValidation

  const editorRef = ref<{ editor: import('@tiptap/core').Editor } | null>(null)

  /**
   * The id of the block holding the caret, mirrored onto a ref because
   * `selectedBlock()` reads live editor state that no ref invalidates.
   */
  const caretBlockId = ref<string | null>(null)

  const toast = useToast()

  const review = useEditorReview({
    ydoc,
    provider,
    liveStatus,
    collabUser,
    signedInUid,
    enforced,
    mayModerate,
    blockMetaNames: () => page.value?.blockMetaNames,
    editorRef,
    caretBlockId,
    toast,
  })
  const { reviewer, blockMeta, actorNames, caretStanding, markSelectedBlockReviewed } = review

  const comments = useEditorComments({
    ydoc,
    provider,
    liveStatus,
    collabUser,
    reviewer,
    editorRef,
    toast,
  })
  const { commentDraft, threadsShownFor, commentOnSelection } = comments

  const {
    status: commitStatus,
    error: commitError,
    lastSavedAt,
    externalChange,
    commitFieldErrors,
    markDirty,
    save: saveToHistory,
  } = useDrupalCommitState({
    ydoc,
    nid,
    initialChanged,
  })

  // A fresh commit-side 422 mapping is authoritative — it just validated the
  // exact payload — so it reclaims every slot from the advisory lane. The
  // empty transition (a successful commit clearing the errors) leaves the
  // lane alone: a dry run pending during the save stays scheduled.
  watch(commitFieldErrors, (byName) => {
    if (Object.keys(byName).length > 0) fieldValidation.reset()
  })

  // Per-field messages → the form's error slots: the commit path's 422
  // mapping (`_meta.commit_error`, JSON:API-name-keyed, translated to
  // frontmatter keys — the title is a base field, outside the model) overlaid
  // with the type-time dry-run lane (OKB-53), which owns the slot of any
  // field edited since. Same slots, so both error kinds render identically.
  watch([commitFieldErrors, frontmatter.model, fieldValidation.liveErrors], ([byName, model, live]) => {
    const keyByName = new Map(model.map(f => [f.name, f.key]))
    keyByName.set(TITLE_KEY, TITLE_KEY)
    const mapped: Record<string, string[]> = {}
    for (const [name, messages] of Object.entries(byName)) {
      const key = keyByName.get(name)
      if (key) mapped[key] = messages
    }
    frontmatter.errors.value = { ...mapped, ...live }
  }, { immediate: true })

  // Render-ready peer list for the presence strip: same awareness states
  // that feed the peer count, mapped + self-flagged (self sorts first).
  // Kept as is while it reads the same, so a peer's caret move re-renders
  // nothing built from it — the review pane among them.
  const presence = computed<PresencePeer[]>((previous) => {
    const next = presenceFromStates(
      awarenessStates.value,
      provider.value?.awareness?.clientID ?? null,
      canViewProfiles.value,
    )
    return previous && samePresence(previous, next) ? previous : next
  })

  const savedAgo = useRelativeTime(lastSavedAt)

  const { mentionQuery, mentionItems } = useMentionSearch()

  useBeforeUnloadGuard(computed(() => commitStatus.value === 'dirty' || commitStatus.value === 'saving'))

  // A person's picture goes to the peers of this page only; an agent wears its
  // own mark.
  // - Only with `access user profiles`: without it no picture shows at all.
  // - Read in the browser, so the server render stays within its request cap.
  // - It may arrive after the session has joined.
  const ownPicture = ref<string>()
  if (import.meta.client) {
    const drupalBase = useRuntimeConfig().public.drupalBaseUrl as string | undefined
    watch(
      [() => meAsync.data.value, canViewProfiles],
      async ([actor, mayShow]) => {
        if (!mayShow || !actor?.uid || actor.via) {
          ownPicture.value = undefined
          return
        }
        const profile = await $fetch<CeUserProfile>(`/api/drupal-ce/user/${actor.uid}`)
          .catch((): CeUserProfile => ({}))
        ownPicture.value = profileAvatarPicture(profile, drupalBase)
      },
      { immediate: true },
    )
  }
  watch(
    [ownPicture, () => provider.value?.awareness],
    ([picture, awareness]) => {
      if (collabUser.picture === picture) return
      collabUser.picture = picture
      awareness?.setLocalStateField('user', { ...collabUser })
    },
    { immediate: true },
  )

  // The page renders `v-if="page"`, so SSR waits for the page here.
  await Promise.all([pageAsync, meAsync])
  openAnswerAt = Date.now()
  // A failed identity fetch is not fatal — the editor still works, peers just
  // see the generic label until the next session.
  if (meAsync.data.value?.name) collabUser.name = meAsync.data.value.name
  // The account behind this peer: its stable color, shared by carets, per-field
  // indicators and the presence strip, and the uid the strip's avatar links to.
  if (meAsync.data.value?.uid) {
    collabUser.uid = meAsync.data.value.uid
    collabUser.color = collabColor(meAsync.data.value.uid)
  }
  // Publish `via` so peers name the agent by its owner: "name via claude".
  if (meAsync.data.value?.via) collabUser.via = meAsync.data.value.via
  signedInUid.value = meAsync.data.value?.uid ?? null
  // An unreachable backend must not read as "this page does not exist" —
  // pass the server's own status through so the error page offers a retry
  // instead of a dead end. This runs before any collab session exists; once
  // the editor is live, backend failures stay in the banner/chip lane.
  if (pageAsync.error.value) {
    const status = Number((pageAsync.error.value as { statusCode?: number }).statusCode) || 503
    // `fatal` is what makes this surface as the branded error page on a
    // client-side navigation too — without it Nuxt aborts the navigation
    // silently and the reader is left on the previous page.
    throw createError({ statusCode: status, statusMessage: 'Page unavailable', fatal: true })
  }
  if (!page.value) {
    throw createError({ statusCode: 404, statusMessage: 'Page not found', fatal: true })
  }

  /**
   * Commit to Drupal history. Returns whether the commit landed — the page
   * owns what happens next.
   *
   * The committed document stays as it is. A session holding the editor must
   * never empty the fragment: ProseMirror always has a blank paragraph, and
   * the next transaction writes it back as content. Seeding paths read that
   * as hydrated, so nothing re-seeds and later peers get a blank page.
   * `_meta.last_commit_hash` already records that fragment and Drupal agree.
   */
  async function save(): Promise<boolean> {
    // Before the body is in the editor, the doc holds nothing of the page.
    if (!hydrated.value) return false
    await saveToHistory()
    if (commitStatus.value !== 'saved') return false
    // Saving writes a revision and nothing else: the live page moves when
    // somebody publishes.
    toast.add({
      title: t('session.save.savedTitle'),
      description: t('session.save.savedDescription', { title: page.value!.title }),
      icon: 'i-lucide-check',
      color: 'success' as const,
    })
    return true
  }

  // The link bubble's files: this page's attachments and the file picker.
  const pageFiles: PageFileSource = {
    list: () => editorPageFiles.attachments.value,
    pick: async (link) => {
      if (editorRef.value?.editor) await pickPageAttachment(editorRef.value.editor, link)
    },
  }

  // The extensions' texts are fixed when an editor is built: a new locale
  // builds new extensions, and the surface a new editor on the same Y.Doc.
  const editorExtensions = computed(() => buildEditorExtensions(t))
  const extensions = computed(() => [
    ...editorExtensions.value,
    PageFileLinks.configure({ files: pageFiles.list }),
    Collaboration.configure({ document: ydoc }),
    CollaborationCaret.configure({
      provider: provider.value,
      user: collabUser,
      // The extension's default shape; an agent's caret is labelled "fago via claude" in the agent colour (main.css).
      render: (user: AwarenessUser) => {
        const caret = document.createElement('span')
        caret.classList.add('collaboration-carets__caret')
        const label = document.createElement('div')
        label.classList.add('collaboration-carets__label')
        if (user.via) {
          caret.classList.add('okb-agent-caret')
        }
        else {
          const color = user.color ?? FALLBACK_COLOR
          caret.style.borderColor = color
          label.style.backgroundColor = color
          label.style.color = readableInkOn(color)
        }
        label.textContent = actorLabel(user.name ?? FALLBACK_NAME, user.via)
        caret.append(label)
        return caret
      },
      // An agent's selection (`placeCaret` on a quote) wears the agent color too.
      selectionRender: (user: AwarenessUser) => user.via
        ? { class: 'ProseMirror-yjs-selection okb-agent-selection' }
        : defaultSelectionBuilder({ name: user.name ?? FALLBACK_NAME, color: user.color ?? FALLBACK_COLOR }),
    }),
    // Keeps undo redoable across the plugin-view teardowns Tiptap's own menus
    // cause. Mounted beside Collaboration, whose UndoManager it re-asserts.
    CollabHistory,
    // A co-editor deleting the selected node leaves the caret, not a node selection over text.
    NodeSelectionOverTextToCaret,
    // Keeps every touched block on a stable id. Ids are content; nothing else
    // about a block is this side's to write.
    BlockIdMinter,
    // Projects the sidecar's review standing onto the surface, and owns the
    // action that asks Drupal to clear it. Reads the Y.Map live — the
    // extension holds no copy, and writes none.
    ReviewMarks.configure({
      lookup: blockId => sidecarLookup(reviewText.value, blockMeta.value, enforced.value, reviewer.value, actorNames.value)(blockId),
      labels: reviewText.value,
      approve: (item, step) => review.approveItem(item, step),
    }),
    // Marks the blocks a conversation is open on, and owns the action that
    // starts one. The thread itself is composed in the drawer — nothing is
    // written until there is a message.
    CommentMarks.configure({
      threads: () => readThreads(ydoc),
      labels: commentMarginLabels(t),
      blockLabels: reviewText.value,
      openThread: (draft) => { commentDraft.value = draft },
      showThreads: (blockId, threadId) => {
        threadsShownFor.value = { blockId, threadId, at: Date.now() }
      },
      startThread: pos => commentOnSelection(pos),
    }),
  ])

  // A session the collab server rejected must not accept local keystrokes:
  // the doc would fork in isolation — no presence, no sync, and nothing
  // ever committed. Lock the editor instead; it unlocks when a websocket
  // retry authenticates (useLiveCollab's onAuthenticated resets the status,
  // e.g. after signing in in another tab).
  // `emitUpdate: false` and the isEditable guard both matter: setEditable
  // fires the editor's 'update' event by default, which markDirty listens to —
  // an unguarded call here marks a freshly-opened, untouched doc as having
  // unsaved changes and re-dirties the state mid-save, aborting saveAndExit's
  // post-commit toast/navigation.
  // Also locked until hydrated: a keystroke before the seed lands would make
  // the fragment non-empty, so the seed is skipped and the page saves as only
  // the typed text.
  const hydrated = ref(false)
  /** Whether the editor takes keystrokes: `editor.isEditable` is not reactive (ueberdosis/tiptap#5591). */
  const acceptsInput = computed(() => editorAcceptsInput(hydrated.value, liveStatus.value))
  watchEffect(() => {
    const editor = editorRef.value?.editor
    if (!editor) return
    if (editor.isEditable !== acceptsInput.value) editor.setEditable(acceptsInput.value, false)
  })

  /** Whether the caret sits in a table — what the bubble's table group keys on. */
  const caretInTable = ref(false)

  /** The selected image or file card: its position and file. */
  const embedSelection = ref<ReturnType<typeof selectedEmbed>>(null)

  /** The editor the session listens to: a locale change builds a new one. */
  let listening: Editor | null = null
  /** Whether a seed finished on a live editor: until then, each new editor seeds. */
  let seeded = false
  watchEffect(() => {
    const editor = editorRef.value?.editor
    if (!synced.value || !editor || !page.value) return
    if (editor === listening) return
    listening = editor
    hydrate(editor, page.value.body ?? '').catch(showLoadError)
  })

  /** Why the body is not in the editor; the chip shows it over any commit state. */
  const loadError = ref<string | null>(null)

  /** Reports a body that could not be loaded; the editor stays read-only. */
  function showLoadError(error: unknown) {
    console.error('Loading the page body into the editor failed', error)
    loadError.value = t('session.load.failed')
  }

  /** Marks the session dirty on file-list edits: they fire no editor update. */
  function observeFileLists() {
    for (const key of PAGE_FILE_KEYS) {
      fileArray(ydoc, key).observe(markDirty)
    }
    hiddenFileMap(ydoc).observe(markDirty)
    fileNameMap(ydoc).observe(markDirty)
  }

  /**
   * Listens to an editor. Until a seed finished, it seeds an empty fragment
   * first: the seed itself is no edit. Later editors show the Y.Doc as it stands.
   */
  async function hydrate(editor: Editor, body: string) {
    if (!seeded) {
      await seedEmptyFragment(ydoc, editor.schema, body, () => editor.isDestroyed)
      if (editor.isDestroyed) return
      seeded = true
      observeFileLists()
    }
    editor.on('update', markDirty)
    const trackCaret = () => {
      const node = selectedBlock()?.node
      caretBlockId.value = node ? blockIdOf(node) : null
      caretInTable.value = editor.isActive('table')
      embedSelection.value = selectedEmbed(editor.state)
    }
    editor.on('selectionUpdate', trackCaret)
    // Also on doc change: BlockIdMinter can give the caret's block an id it
    // did not have.
    editor.on('update', trackCaret)
    trackCaret()
    hydrated.value = true
    // Block copy and "Copy as Markdown" write the clipboard after a render.
    preloadMarkdownRenderer()
  }

  /**
   * Drop the Y.Doc fragment and re-seed from Drupal's last committed
   * markdown via the same path as initial hydration. Commit lane returns
   * to 'saved' (or 'never-saved' if there's no commit yet).
   */
  async function revert() {
    if (!page.value) return
    const initialBody = page.value.body ?? ''
    const json = initialBody ? await parseMarkdownToJson(initialBody) : null
    const editor = editorRef.value?.editor
    if (!editor) return
    const fragment = ydoc.getXmlFragment('default')
    Y.transact(ydoc, () => {
      if (fragment.length > 0) fragment.delete(0, fragment.length)
      if (json) {
        const seedDoc = prosemirrorJSONToYDoc(editor.schema, json, 'default')
        Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(seedDoc))
      }
    })
    commitStatus.value = lastSavedAt.value ? 'saved' : 'never-saved'
    commitError.value = null
  }

  /** Reloads the page. */
  function reload() { window.location.reload() }

  /**
   * Puts the cursor in a block and scrolls it into view — how the review
   * drawer hands a blocker over to the editor. A row whose block has since
   * gone is a no-op rather than a thrown position.
   */
  function goToBlock(pos: number) {
    const editor = editorRef.value?.editor
    if (!editor || pos >= editor.state.doc.content.size) return
    editor.chain().focus().setTextSelection(pos + 1).scrollIntoView().run()
  }

  /**
   * The top-level block the selection is in, read off the live selection: a
   * peer's transaction remaps a selection, never a stored position.
   */
  function selectedBlock() {
    const state = editorRef.value?.editor?.state
    if (!state) return null
    const pos = topLevelBlockPos(state)
    if (pos === null) return null
    const node = state.doc.nodeAt(pos)
    return node ? { pos, node } : null
  }

  /**
   * The document as it stands in the editor, in the `.md` body form — the
   * working copy, which no address serves until a commit lands.
   */
  async function markdown(): Promise<string> {
    const doc = editorRef.value?.editor?.state.doc
    return doc ? serializeDocToMarkdown(doc) : ''
  }

  const blockMenu = useBlockMenu({
    editorRef,
    selectedBlock,
    blockMeta,
    enforced,
    reviewer,
    actorNames,
    threads: comments.threads,
    markSelectedBlockReviewed,
    commentOnSelection,
    toast,
    t,
  })

  /**
   * Keeps the caret where an insert put it: the `[[` and `[^` pickers close on
   * editor blur, and a closing dropdown gives the focus back to its trigger. A
   * menu left without inserting never focused the editor, so the focus goes
   * back to the (+) button, which is what a keyboard user needs.
   */
  function onInsertMenuCloseAutoFocus(event: Event) {
    if (editorRef.value?.editor?.isFocused) event.preventDefault()
  }

  // Formatting toolbar, in two halves so the collapse can drop the extended
  // one and leave B · I · ＋: the (+) insert menu is the one insert control
  // that survives it.
  const toolbarItems = computed(() => [toolbarMarkItems(t), [{
    ...insertToolbarItem(t, menuTexts.value.slash),
    content: { onCloseAutoFocus: onInsertMenuCloseAutoFocus },
  }]])

  /** The slash menu's rows where the caret is. */
  const slashMenuItems = computed(() => {
    const editor = editorRef.value?.editor
    return editor ? slashItemsAtCaret(editor, menuTexts.value.slash) : menuTexts.value.slash
  })

  // The per-block tools beside the toolbar. Both act on the block holding the
  // cursor. Inserts live in (+), attach in the ⋯ menu. Comment is always
  // shown; mark-reviewed only where a step is pending, since that is the only
  // state the sign-off has something to record.
  //
  // A sign-off the rule refuses says so here too, on the margin checkmark's
  // pattern: `aria-disabled` with the reason as the tooltip, the click turned
  // down in the handler. Nuxt UI's own `disabled` drops the tooltip, which is
  // the whole of what the control has to say.
  const toolbarTrailingItems = computed(() => [
    [
      ...(caretStanding.value.step
        ? [{
            icon: 'i-lucide-badge-check',
            tooltip: { text: caretStanding.value.refusal ?? toolbarLabels.value.markReviewed },
            'aria-label': toolbarLabels.value.markReviewed,
            ...(caretStanding.value.refusal ? { 'aria-disabled': 'true' } : {}),
            onClick: markSelectedBlockReviewed,
          }]
        : []),
      {
        icon: 'i-lucide-message-square-plus',
        tooltip: { text: toolbarLabels.value.commentOnBlock },
        'aria-label': toolbarLabels.value.commentOnBlock,
        onClick: () => commentOnSelection(),
      },
    ],
  ])

  // Bubble toolbar: selection ops from toolbarItems, plus Comment on the
  // passage — and, with the caret in a table, that table's row and column
  // controls. A selected image or file card gets embedBubbleItems instead.
  // None while locked, where the bubble does not show: Nuxt UI's toolbar reads
  // no editor state on a locked editor, so only new items redraw it on the unlock.
  const bubbleItems = computed(() => !acceptsInput.value ? [] : [
    [
      { kind: 'mark', mark: 'bold', icon: 'i-lucide-bold', 'aria-label': toolbarLabels.value.bold, tooltip: { text: toolbarLabels.value.bold } },
      { kind: 'mark', mark: 'italic', icon: 'i-lucide-italic', 'aria-label': toolbarLabels.value.italic, tooltip: { text: toolbarLabels.value.italic } },
      { kind: 'mark', mark: 'strike', icon: 'i-lucide-strikethrough', 'aria-label': toolbarLabels.value.strikethrough, tooltip: { text: toolbarLabels.value.strikethrough } },
      { kind: 'mark', mark: 'code', icon: 'i-lucide-code', 'aria-label': toolbarLabels.value.inlineCode, tooltip: { text: toolbarLabels.value.inlineCode } },
      { kind: 'link', icon: 'i-lucide-link', 'aria-label': toolbarLabels.value.link, tooltip: { text: toolbarLabels.value.link } },
      { kind: 'docLink', icon: 'i-lucide-file-symlink', 'aria-label': toolbarLabels.value.linkToPage, tooltip: { text: toolbarLabels.value.linkToPageTooltip } },
    ],
    [
      { kind: 'heading', level: 2, icon: 'i-lucide-heading-2', 'aria-label': toolbarLabels.value.heading2, tooltip: { text: toolbarLabels.value.heading2 } },
    ],
    ...(caretInTable.value ? [menuTexts.value.tableBubble] : []),
    [
      {
        icon: 'i-lucide-message-square-plus',
        'aria-label': toolbarLabels.value.comment,
        tooltip: { text: toolbarLabels.value.commentOnSelection },
        onClick: () => commentOnSelection(),
      },
    ],
  ])

  /** The bubble on a selected image, file card or HTML/PDF embed: download, rename (the toolbar's `rename` slot), replace, size, delete, comment. */
  const embedBubbleItems = computed(() => {
    if (!acceptsInput.value) return []
    const embed = embedSelection.value
    const file = embed?.file ? editorPageFiles.resolved.value[embed.file] : undefined
    const url = file ? fileDownloadUrl(file) : undefined
    const editor = () => editorRef.value?.editor
    return [
      [
        ...(url ? [{ icon: 'i-lucide-download', to: url, download: true, target: '_blank', 'aria-label': toolbarLabels.value.download, tooltip: { text: toolbarLabels.value.download } }] : []),
        ...(url && embed?.file ? [{ slot: 'rename' as const, file: embed.file }] : []),
        {
          icon: 'i-lucide-refresh-cw',
          'aria-label': toolbarLabels.value.replace,
          tooltip: { text: toolbarLabels.value.replace },
          onClick: () => {
            const live = editor()
            const now = live && selectedEmbed(live.state)
            if (now) void replacePageFile(live, now.pos)
          },
        },
        ...(embed?.type === 'image' && embed.file ? [imageSizeItem(embed, editor, menuTexts.value.imageSize)] : []),
        {
          icon: 'i-lucide-trash',
          'aria-label': toolbarLabels.value.delete,
          tooltip: { text: toolbarLabels.value.delete },
          onClick: () => editor()?.chain().focus().deleteSelection().run(),
        },
      ],
      [
        {
          icon: 'i-lucide-message-square-plus',
          'aria-label': toolbarLabels.value.comment,
          tooltip: { text: toolbarLabels.value.commentOnBlock },
          onClick: () => commentOnSelection(),
        },
      ],
    ]
  })

  return {
    page: page as Ref<Page>,
    provider,
    liveStatus,
    peers,
    presence,
    synced,
    deletedRemotely,
    keptCopy,
    keptCopyBlocks,
    discardKeptCopy,
    commitStatus,
    commitError,
    loadError,
    lastSavedAt,
    savedAgo,
    externalChange,
    entityFields,
    fieldsSeeded,
    entityField,
    setEntityField,
    fieldPeers,
    focusEntityField,
    frontmatter,
    editorRef,
    hydrated,
    blockMeta,
    actorNames,
    reviewer,
    me,
    goToBlock,
    extensions,
    slashMenuItems,
    editorHandlers,
    historyItems: computed(() => historyItems(t)),
    ...blockMenu,
    toolbarItems,
    toolbarExtendedItems: computed(() => toolbarExtendedItems(t)),
    toolbarOverflowItems: computed(() => toolbarOverflowItems(t)),
    toolbarTrailingItems,
    bubbleItems,
    embedBubbleItems,
    mentionQuery,
    mentionItems,
    docItems,
    searchDocs,
    docLabel,
    resolveTarget,
    pageFiles,
    editorPageFiles,
    markdown,
    save,
    revert,
    reload,
    approveItem: review.approveItem,
    approveAll: review.approveAll,
    signedOff: review.signedOff,
    refusedSignOffs: review.refusedSignOffs,
    markSelectedBlockReviewed,
    ...comments,
  }
}
