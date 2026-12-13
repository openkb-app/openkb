import { createError, type H3Event } from 'h3'
import {
  fetchCePage,
  fetchCeWorkingCopy,
  fetchFrontmatterSpecs,
  fetchInlineComments,
  type PageVersion,
  type CePageRead,
} from './drupal'
import { forwardedAuthHeaders } from './actor'
import { asCollabServer, collabIdentityConfigured } from './collab-identity'
import { mapCeFieldValues, type FieldSpec, type FieldValues } from '#shared/entity-fields'
import { pageChangedSeconds, pageFrontmatter, pageMarkdown, projectFields } from './frontmatter'
import { pageSources } from './okf'
import { resolveDocNids } from './doc-links'
import { publicOrigin } from './public-origin'
import { liveContent, liveThreads, type LiveContent } from './session-read'
import { ceFileLists } from './commit-files'
import { resolveFileUuids } from './files'
import type { PageFileLists } from '#shared/utils/page-files'
import { threadsOfRecords } from './collab-comments'
import { blockVersions } from './block-versions'
import { decodePageEntities } from './comark-entities'
import { fetchModerationStatus } from './moderation'
import {
  blockByline,
  contributorsSince,
  fieldKeyOf,
  NO_ACTOR_NAMES,
  parseBlockMeta,
  type BlockMetaMap,
  TITLE_REVIEW_KEY,
  type ActorNames,
  type PageBlock,
  type ReviewStep,
} from '#shared/page-blocks'
import type { CommentThread } from '#shared/block-comments'
import { awaitingReview, canPublishNow, type ModerationStatus } from '#shared/utils/moderation'

/**
 * Read-only knowledge-base access, shared by the `.md` server route and the
 * MCP read tool (server/utils/mcp-tools/get-page-for-editing.ts).
 *
 * There is one code path per read: the `.md` GET endpoint and the MCP tool
 * route through the functions here, so an agent reading a page over MCP sees
 * exactly what the HTTP endpoint serves — same projection, same upstream, same
 * actor-scoped auth (Drupal enforces everything; the request's Bearer token or
 * cookie is forwarded unchanged). Search is not here: it does not go through
 * Drupal at all (server/utils/kb-search.ts).
 */

/**
 * A knowledge-base page in the shapes the `.md` route and MCP
 * `getPageForEditing` need.
 */
export interface KbPage {
  nid: number
  /** The space-scoped alias this page is addressed by (`/team-wiki/x`). */
  path: string
  title: string
  /** Exposed fields, in form-display order, keyed as `updateFields` takes them. */
  frontmatter: Record<string, unknown>
  /**
   * The whole page in the `.md` format: the OKF frontmatter block
   * (./frontmatter.ts) above the canonical comark/MDC body. The one carrier
   * of the body — a reader that wants the body alone strips the block.
   *
   * The body is the stored one, canonical but for the exceptions ADR 0024
   * names.
   */
  markdown: string
  /**
   * Block id → the block's version, for `updateBlocks` to send back as
   * `expect`. Derived from the body, never stored — see
   * server/utils/block-versions.ts.
   */
  versions: Record<string, string>
  /**
   * Where the page stands editorially, for the account reading it. Absent
   * when {@link KbPageOptions.withStatus} was not asked for, when the reader
   * may not edit the page, or when the status read failed.
   */
  status?: PageStatus
  /**
   * The conversations open about this page's blocks, resolved ones
   * included — the caller decides which of them to serve. Only a working-copy
   * read carries them, and that read is the editors' (ADR 0006).
   */
  comments?: CommentThread[]
  /**
   * The page this one sits under in its space's tree. Absent for a top-level
   * page and a parent the reader may not see.
   */
  parent?: PageRef
  /**
   * The working copy's files the reader may download. Only a working-copy
   * read with {@link KbPageOptions.withFiles} carries them.
   */
  files?: PageFile[]
}

/** One file of a page, as an agent reads it. */
export interface PageFile {
  uuid: string
  /** The file ID, as tool_api__file_download_url takes it. */
  id: number
  /** Its name on this page. */
  name: string
  mime: string
  /** Bytes. */
  size: number
}

/** A page named by its path and node id. */
export interface PageRef {
  path: string
  nid: number
}

/**
 * The editorial standing of one page, as a client can state it rather than
 * infer it (OKB-173).
 *
 * Answered from Drupal's own moderation read, so `can_publish` is *this*
 * account's answer and not a global one. The keys are the wire's, not the
 * status document's — this is the shape the MCP `getPageForEditing` tool
 * declares.
 */
export interface PageStatus {
  /** A forward draft sits on top of the published revision. */
  draft_exists: boolean
  /** How many review items of the working copy wait for review. */
  blocks_pending: number
  /** Those items, one entry per step owed. */
  pending: PendingItem[]
  /**
   * This account may publish the working copy: it holds the transition, there
   * is something to publish, and the review gate would not refuse it.
   */
  can_publish: boolean
}

/** One review step an item of the working copy still owes. */
export interface PendingItem {
  /** The sidecar key: a block id, a removed block's id, or `field:<frontmatter key>`. */
  block: string
  change: 'added' | 'changed' | 'moved' | 'removed' | 'renamed'
  /** Who the step is waiting on; empty when no writer was witnessed. */
  by: Array<{ uid: number, name?: string, via?: string }>
  step: ReviewStep
}

export interface KbPageOptions {
  /**
   * Which revision to project. `'default'` (the default) is the published
   * resource `GET /api/kb/<space>/<slug>.md` serves; `'working-copy'` is the draft
   * subresource's, i.e. the forward draft when one exists and the published
   * content when none does.
   */
  version?: PageVersion
  /**
   * Also report {@link PageStatus}. It costs the moderation read, so only the
   * surfaces that answer editorial questions ask for it.
   */
  withStatus?: boolean
  /**
   * Also report the block conversations, on a working-copy read. Free while a
   * session is open — the document already holds them — and one Drupal read
   * otherwise.
   */
  withComments?: boolean
  /**
   * Also report the page's files, on a working-copy read. One Drupal read per
   * file, under the caller's carrier.
   */
  withFiles?: boolean
}

/**
 * Resolves a page by its space-scoped path and projects it. Returns `null` when
 * no page lives at that path (the caller maps it to a 404 / tool error). A
 * trailing `.md` on the path is tolerated so the same value works as a filename.
 *
 * Both revisions are the CE page itself: `custom_elements.entity_ce_display
 * .node.kb_page.full` carries the body and every frontmatter field, so one
 * Drupal request answers each (the schema fetch behind
 * {@link fetchFrontmatterSpecs} is the exposure contract, not the page).
 *
 * The working copy is served to the accounts that may write the page: it is
 * where an edit starts, and the surfaces asking for it are the editing ones.
 * A caller without the `Edit` task is refused with a 403 — never the published
 * body under a draft address. An editor whose page carries no forward draft
 * (or who may not see one) is served the revision they may read, which is the
 * one their write would start from.
 *
 * The working copy costs a second request only where the page says a forward
 * draft is there to read ({@link fetchCeWorkingCopy}); on a page carrying
 * none, the page just read is the working copy.
 */
export async function getKbPage(
  event: H3Event,
  path: string,
  options: KbPageOptions = {},
): Promise<KbPage | null> {
  const found = await fetchCePage(event, path.replace(/\.md$/, ''))
  if (!found) return null
  const { page, props, canEdit } = found
  const specs = await fetchFrontmatterSpecs(event)
  // The tree is the space's, not a revision's, so the page read answers it.
  const parent = pageRef(props.parent)

  if (options.version !== 'working-copy') {
    const published: RevisionRead = {
      specs,
      nid: page.nid,
      path: page.path,
      title: page.title,
      storedBody: page.body,
      values: mapCeFieldValues(specs, props),
      moderationState: props.moderationState,
      blockMeta: parseBlockMeta(page.blockMeta),
      names: page.blockMetaNames,
      changed: props.changed,
    }
    const status = await pageStatus(event, options, found)
    return project(event, published, status, undefined, parent)
  }

  if (!canEdit) {
    throw createError({ statusCode: 403, statusMessage: 'Not allowed to read the working copy' })
  }

  const draft = await fetchCeWorkingCopy(forwardedAuthHeaders(event), page.nid, found)
  const values = mapCeFieldValues(specs, draft.props)

  // A draft read answers with the live session when one is open — see
  // ./session-read. The published read never does: what is live is by
  // definition uncommitted, so it cannot be part of the published resource.
  const live = await liveContent(page.nid, specs)
  const workingCopy: RevisionRead = {
    specs,
    nid: page.nid,
    path: page.path,
    title: draft.page.title,
    storedBody: live?.body ?? draft.page.body,
    values: live ? { ...values, ...live.fields } : values,
    moderationState: draft.props.moderationState,
    blockMeta: live?.blockMeta ?? parseBlockMeta(draft.page.blockMeta),
    names: draft.page.blockMetaNames,
    changed: draft.props.changed,
  }
  const status = await pageStatus(event, options, found, live, draft.page.blockMetaNames)
  const comments = await pageComments(options, page.nid)
  const projected = await project(event, workingCopy, status, comments, parent)
  if (!options.withFiles) return projected
  const files = await downloadableFiles(forwardedAuthHeaders(event), live?.files ?? ceFileLists(draft.props))
  return { ...projected, files }
}

/**
 * The files on the lists the caller may download, attachments then images,
 * each once and named as on the page. Drupal answers only those files.
 */
async function downloadableFiles(auth: Record<string, string>, lists: PageFileLists): Promise<PageFile[]> {
  const uuids = [...new Set([...lists.attachments, ...lists.images])]
  const resolved = await resolveFileUuids(auth, uuids)
  return uuids.flatMap((uuid) => {
    const file = resolved[uuid]
    if (!file) return []
    return [{ uuid, id: file.fid, name: lists.names?.[uuid] || file.name, mime: file.mime, size: file.size }]
  })
}

/**
 * The page's conversations, or `undefined` when they were not asked for or
 * this server has no identity to ask Drupal with.
 *
 * A live session is the answer when one holds them: it carries what has been
 * said in it and not yet checkpointed, exactly as it carries the body. With no
 * session open, Drupal's copy is the whole of it (ADR 0006) — read as the
 * collab server, the way the session seeds itself (server/plugins/hocuspocus.ts),
 * because `use inline comments api` is a permission the caller's own carrier
 * need not hold and an agent token's scopes never name. A failed read is
 * raised: silence here is indistinguishable from "nobody has said anything".
 */
async function pageComments(
  options: KbPageOptions,
  nid: number,
): Promise<CommentThread[] | undefined> {
  if (!options.withComments) return undefined
  const live = await liveThreads(nid)
  if (live) return live
  if (!collabIdentityConfigured()) return undefined
  const stored = await asCollabServer(auth => fetchInlineComments(auth, 'node', nid))
  return threadsOfRecords(stored.messages ?? [])
}

/**
 * The page's editorial standing, or `undefined` when it was not asked for
 * or cannot be answered.
 *
 * The one source is `GET /openkb/node/<nid>/moderation` — the read the editor
 * chrome and the publish path already run, under the caller's own carrier, so
 * `can_publish` is this account's answer. That route is gated on `node.update`,
 * which is exactly what `canEdit` reports, so a reader who may not edit is
 * never sent into a 403.
 *
 * `blocks_pending` and `pending` are Drupal's `reviewBlockers`, on the
 * **working copy** whichever revision this read projects: that is the revision
 * a publish transitions.
 *
 * `can_publish` is the strict question: publishing now puts the page live.
 * The editor's toolbar asks a looser one — where a sign-off is what publishes,
 * pressing Publish records the ask instead of being refused — so this adds the
 * blockers to {@link canPublishNow}.
 *
 * A read served from a live session answers for the session: its uncommitted
 * edits are a draft, and the flags they owe are estimated off the session's
 * sidecar ({@link awaitingReview}). Items the session holds no entry for keep
 * Drupal's answer.
 *
 * A status that cannot be established leaves the field off rather than failing
 * the page: the content is what was asked for, the standing is the extra.
 */
async function pageStatus(
  event: H3Event,
  options: KbPageOptions,
  read: CePageRead,
  /** The live session the read was served from. */
  live?: LiveContent | null,
  /** The names the session's sidecar refers to. */
  names: ActorNames = NO_ACTOR_NAMES,
): Promise<PageStatus | undefined> {
  if (!options.withStatus || !read.canEdit) return undefined

  let moderation: ModerationStatus
  try {
    moderation = await fetchModerationStatus(forwardedAuthHeaders(event), read.page.nid)
  }
  catch {
    return undefined
  }

  const meta = live?.blockMeta ?? {}
  const uncommitted = live?.uncommitted ?? false
  const owed = awaitingReview(meta, moderation)
  const pending = Object.entries(owed).flatMap(([id, steps]) => steps.map(step => meta[id] === undefined
    ? drupalItem(moderation, id, step)
    : pendingItem(id, meta[id], step, names)))

  return {
    // A never-published page keeps Drupal's answer, as the tool schema states.
    draft_exists: moderation.hasUnpublishedChanges || (uncommitted && moderation.hasPublishedRevision),
    blocks_pending: Object.keys(owed).length,
    pending,
    can_publish: canPublishNow(moderation, uncommitted) && pending.length === 0,
  }
}

/** One owed step as Drupal's `reviewBlockers` names it. */
function drupalItem(moderation: ModerationStatus, id: string, step: ReviewStep): PendingItem {
  const blocker = moderation.reviewBlockers.find(b => b.item === id && b.step === step)
  return { block: id, change: blocker?.kind ?? 'changed', by: blocker?.by ?? [], step }
}

/** What kind of change a review item holds: a rename, a field change, or a block's. */
function pendingChangeKind(id: string, block: PageBlock | undefined): PendingItem['change'] {
  if (id === TITLE_REVIEW_KEY) {
    return 'renamed'
  }
  if (fieldKeyOf(id) !== null) {
    return 'changed'
  }
  if (block?.deleted) {
    return 'removed'
  }
  if (block?.added) {
    return 'added'
  }
  if (block?.moved) {
    return 'moved'
  }
  return 'changed'
}

/**
 * The session's estimate of one owed step, with the writers it waits on named
 * from the contributors. The agent step waits on what was written through an
 * agent, so it names only those contributions.
 */
function pendingItem(id: string, block: PageBlock | undefined, step: ReviewStep, names: ActorNames): PendingItem {
  const change = pendingChangeKind(id, block)
  // A uid can be credited twice: in person and through an agent.
  const by = contributorsSince(block, step).flatMap((uid) => {
    const credited = blockByline(block, names).contributors.filter(c => c.uid === uid && (step !== 'agent' || c.agent))
    return credited.length === 0
      ? [{ uid }]
      : credited.map(c => ({ uid, ...(c.name ? { name: c.name } : {}), ...(c.via ? { via: c.via } : {}) }))
  })
  return { block: id, change, by, step }
}

/** One revision of a page, as a {@link KbPage} is built from it. */
interface RevisionRead {
  specs: FieldSpec[]
  nid: number
  path: string
  title: string
  storedBody: string
  values: FieldValues
  /** The CE props the frontmatter reads, as Drupal sent them. */
  moderationState: unknown
  changed: unknown
  blockMeta: BlockMetaMap
  names: ActorNames
}

/** Builds the {@link KbPage} of one revision. */
async function project(
  event: H3Event,
  revision: RevisionRead,
  status?: PageStatus,
  comments?: CommentThread[],
  parent?: PageRef,
): Promise<KbPage> {
  // Whoever reads here reads source — a model over MCP, a person on the
  // `.md` address — so the body carries characters, not entities a stored
  // body may hold (ADR 0014). Frontmatter values are never markdown.
  const body = decodePageEntities(revision.storedBody)
  const fields = projectFields(revision.specs, revision.values)
  const auth = forwardedAuthHeaders(event)
  const frontmatter = pageFrontmatter({
    title: revision.title,
    fields,
    moderationState: typeof revision.moderationState === 'string' ? revision.moderationState : null,
    blockMeta: revision.blockMeta,
    names: revision.names,
    changed: pageChangedSeconds(revision.changed),
    sources: await pageSources(body, {
      pages: nids => resolveDocNids(auth, nids),
      origin: publicOrigin(event),
    }),
  })
  return {
    nid: revision.nid,
    path: revision.path,
    title: revision.title,
    frontmatter: fields,
    markdown: pageMarkdown(frontmatter, body),
    versions: blockVersions(revision.storedBody),
    ...(status ? { status } : {}),
    ...(comments ? { comments } : {}),
    ...(parent ? { parent } : {}),
  }
}

/** The CE page's `parent` prop, or `undefined` when it names none. */
function pageRef(raw: unknown): PageRef | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const { path, nid } = raw as { path?: unknown, nid?: unknown }
  return typeof path === 'string' && typeof nid === 'number' ? { path, nid } : undefined
}
