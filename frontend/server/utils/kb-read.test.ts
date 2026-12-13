import { parseBlockMeta, type ActorNames } from '#shared/page-blocks'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fieldSpecs } from '#shared/entity-fields'
import { getKbPage } from './kb-read'
import { makeEvent } from '../test-support/h3'
import { blockVersion } from './block-versions'
import { splitTitleHeading } from './title-heading'
import type { ModerationStatus, ReviewBlocker } from '#shared/utils/moderation'

/**
 * Which requests a read costs, and where its values come from.
 *
 * Both reads are CE pages: the display carries the body and every frontmatter
 * field, so one request answers each. The working copy costs a second only
 * where a forward draft is there to read, and it is served to the accounts
 * that may write the page.
 */

/**
 * The one parser both `kb-read.ts` and `block-versions.ts` reach for, wrapped
 * so a read's parse cost is assertable and so the parse-error branch can be
 * driven on demand. The implementation stays the real one.
 */
const parseMarkdown = vi.hoisted(() => vi.fn())
vi.mock('#shared/comark/markdown-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('#shared/comark/markdown-engine')>()
  parseMarkdown.mockImplementation(actual.parseMarkdownToDoc)
  return { ...actual, parseMarkdownToDoc: (md: string) => parseMarkdown(md) }
})

const fetchCePage = vi.fn()
const fetchCeWorkingCopy = vi.fn()
const fetchFrontmatterSpecs = vi.fn()
const fetchInlineComments = vi.fn()

vi.mock('./drupal', () => ({
  drupalBaseUrl: () => 'http://drupal.test',
  fetchCePage: (...a: unknown[]) => fetchCePage(...a),
  fetchCeWorkingCopy: (...a: unknown[]) => fetchCeWorkingCopy(...a),
  fetchFrontmatterSpecs: (...a: unknown[]) => fetchFrontmatterSpecs(...a),
  fetchInlineComments: (...a: unknown[]) => fetchInlineComments(...a),
}))

const collabIdentityConfigured = vi.fn(() => true)
vi.mock('./collab-identity', () => ({
  collabIdentityConfigured: () => collabIdentityConfigured(),
  asCollabServer: (run: (auth: Record<string, string>) => unknown) =>
    run({ Authorization: 'Bearer collab-server' }),
}))

const liveContent = vi.fn()
const liveThreads = vi.fn()
vi.mock('./session-read', () => ({
  liveContent: (...a: unknown[]) => liveContent(...a),
  liveThreads: (...a: unknown[]) => liveThreads(...a),
}))

const resolveFileUuids = vi.fn()
vi.mock('./files', () => ({
  resolveFileUuids: (...a: unknown[]) => resolveFileUuids(...a),
}))

const fetchModerationStatus = vi.fn()
vi.mock('./moderation', () => ({
  fetchModerationStatus: (...a: unknown[]) => fetchModerationStatus(...a),
}))

const SPECS = fieldSpecs({
  properties: {
    description: { type: 'string', 'x-field-name': 'field_kb_description' },
    tags: {
      type: 'array',
      items: { type: 'object', 'x-entity-reference': { entity_type: 'taxonomy_term' } },
      'x-field-name': 'field_kb_tags',
    },
  },
})

const EVENT = makeEvent({})

const CE_PAGE = {
  page: {
    id: 'u-7',
    nid: 7,
    path: '/team-wiki/getting-started',
    title: 'Getting started',
    titleHeading: '# Getting started {#b-0}\n\n',
    body: 'Body text. {#b-1}',
    changed: 1782000000,
    blockMeta: '',
    blockMetaNames: { users: {}, agents: {} } as ActorNames,
    space: null,
  },
  props: {
    title: 'Getting started',
    description: 'An abstract.',
    tags: [{ uuid: 't-1', label: 'platform' }],
  },
  canEdit: false,
  hasDraft: false,
}

/** What {@link fetchCeWorkingCopy} answers: one CE read, either revision. */
/** A sidecar as Drupal stores it. */
function storedSidecar(blocks: Record<string, unknown>): string {
  return JSON.stringify({ v: 1, blocks })
}

function workingCopy(
  page: Partial<typeof CE_PAGE.page> = {},
  props: Record<string, unknown> = {},
) {
  return {
    page: { ...CE_PAGE.page, ...page },
    props: { title: CE_PAGE.page.title, ...props },
    canEdit: true,
    hasDraft: true,
  }
}

describe('getKbPage', () => {
  beforeEach(() => {
    fetchCePage.mockReset().mockResolvedValue(CE_PAGE)
    fetchCeWorkingCopy.mockReset()
    fetchFrontmatterSpecs.mockReset().mockResolvedValue(SPECS)
    liveContent.mockReset().mockReturnValue(null)
    fetchModerationStatus.mockReset()
    resolveFileUuids.mockReset()
  })

  it('projects the published page off the CE page it already read', async () => {
    const page = await getKbPage(EVENT, 'team-wiki/getting-started.md')

    // The page comes back once: the frontmatter block above the body, and the
    // fields structured. No second copy of the body beside it.
    expect(page).toEqual({
      nid: expect.any(Number),
      path: '/team-wiki/getting-started',
      title: 'Getting started',
      frontmatter: { description: 'An abstract.', tags: [{ id: 't-1', label: 'platform' }] },
      markdown: expect.stringContaining('description: An abstract.'),
      // What an updateBlocks op sends back as `expect` (OKB-164).
      versions: { 'b-1': expect.stringMatching(/^[0-9a-f]{12}$/) },
    })
    expect(page!.markdown).toContain('Body text.')
    expect(fetchCePage).toHaveBeenCalledWith(EVENT, 'team-wiki/getting-started')
    expect(fetchCeWorkingCopy).not.toHaveBeenCalled()
  })

  it('reads the working copy over ce-api, off the page the path read already has', async () => {
    const editable = { ...CE_PAGE, canEdit: true }
    fetchCePage.mockResolvedValue(editable)
    fetchCeWorkingCopy.mockResolvedValue(
      workingCopy({ body: 'Draft body.' }, { description: 'Draft abstract.', tags: [] }),
    )

    const page = await getKbPage(EVENT, 'team-wiki/getting-started', { version: 'working-copy' })

    expect(page).toMatchObject({
      markdown: expect.stringContaining('Draft body.'),
      frontmatter: { description: 'Draft abstract.', tags: [] },
    })
    // The path read is handed over, so the live revision is not fetched twice.
    expect(fetchCeWorkingCopy).toHaveBeenCalledWith({}, 7, editable)
  })

  it('reports the parent the page read names, on either revision', async () => {
    const parent = { path: '/team-wiki/handbook', nid: 3 }
    fetchCePage.mockResolvedValue({ ...CE_PAGE, canEdit: true, props: { ...CE_PAGE.props, parent } })
    fetchCeWorkingCopy.mockResolvedValue(workingCopy({ body: 'Draft body.' }))

    expect(await getKbPage(EVENT, 'team-wiki/getting-started')).toMatchObject({ parent })
    expect(await getKbPage(EVENT, 'team-wiki/getting-started', { version: 'working-copy' }))
      .toMatchObject({ parent })
  })

  it('leaves `parent` off a top-level page', async () => {
    fetchCePage.mockResolvedValue({ ...CE_PAGE, props: { ...CE_PAGE.props, parent: null } })

    expect(await getKbPage(EVENT, 'team-wiki/getting-started')).not.toHaveProperty('parent')
  })

  it('reads the stored conversations as the collab server, not as the caller', async () => {
    // `use inline comments api` is a permission no agent scope names, so the
    // caller's own Bearer would be refused where the collab server's is not.
    fetchCePage.mockResolvedValue({ ...CE_PAGE, canEdit: true })
    fetchCeWorkingCopy.mockResolvedValue(
      workingCopy({ body: 'Draft body.' }, { description: 'Draft.', tags: [] }),
    )
    liveThreads.mockResolvedValue(null)
    fetchInlineComments.mockResolvedValue({ messages: [] })

    const page = await getKbPage(EVENT, 'team-wiki/getting-started', {
      version: 'working-copy',
      withComments: true,
    })

    expect(page?.comments).toEqual([])
    expect(fetchInlineComments).toHaveBeenCalledWith(
      { Authorization: 'Bearer collab-server' }, 'node', 7,
    )
  })

  it('raises a failed conversation read rather than reporting no threads', async () => {
    fetchCePage.mockResolvedValue({ ...CE_PAGE, canEdit: true })
    fetchCeWorkingCopy.mockResolvedValue(
      workingCopy({ body: 'Draft body.' }, { description: 'Draft.', tags: [] }),
    )
    liveThreads.mockResolvedValue(null)
    fetchInlineComments.mockRejectedValue(Object.assign(new Error('Boom'), { statusCode: 500 }))

    await expect(getKbPage(EVENT, 'team-wiki/getting-started', {
      version: 'working-copy',
      withComments: true,
    })).rejects.toThrow('Boom')
  })

  it('lets an open collab session speak for the working copy', async () => {
    fetchCePage.mockResolvedValue({ ...CE_PAGE, canEdit: true })
    fetchCeWorkingCopy.mockResolvedValue(
      workingCopy({ body: 'Committed draft.' }, { description: 'Committed.', tags: [] }),
    )
    liveContent.mockResolvedValue({ body: 'Live body.', fields: { description: 'Live.' } })

    const page = await getKbPage(EVENT, 'team-wiki/getting-started', { version: 'working-copy' })

    expect(page).toMatchObject({
      markdown: expect.stringContaining('Live body.'),
      frontmatter: { description: 'Live.' },
    })
  })

  it('lists the working copy\'s files the caller may download, named as on the page', async () => {
    fetchCePage.mockResolvedValue({ ...CE_PAGE, canEdit: true })
    fetchCeWorkingCopy.mockResolvedValue(workingCopy({}, {
      attachments: [{ uuid: 'f-pdf', name: 'Brand guide' }, { uuid: 'f-hidden' }],
      images: [{ uuid: 'f-png' }, { uuid: 'f-pdf' }],
    }))
    // Drupal answers only the files the caller may download.
    resolveFileUuids.mockResolvedValue({
      'f-pdf': { fid: 7, name: 'brand-guide.pdf', mime: 'application/pdf', size: 12 },
      'f-png': { fid: 8, name: 'logo.png', mime: 'image/png', size: 3 },
    })

    const page = await getKbPage(EVENT, 'team-wiki/getting-started', { version: 'working-copy', withFiles: true })

    expect(resolveFileUuids).toHaveBeenCalledWith(expect.anything(), ['f-pdf', 'f-hidden', 'f-png'])
    expect(page?.files).toEqual([
      { uuid: 'f-pdf', id: 7, name: 'Brand guide', mime: 'application/pdf', size: 12 },
      { uuid: 'f-png', id: 8, name: 'logo.png', mime: 'image/png', size: 3 },
    ])
  })

  it('lists the files of an open collab session', async () => {
    fetchCePage.mockResolvedValue({ ...CE_PAGE, canEdit: true })
    fetchCeWorkingCopy.mockResolvedValue(workingCopy({}, { attachments: [{ uuid: 'f-old' }] }))
    liveContent.mockResolvedValue({
      body: 'Live body.',
      fields: {},
      files: { attachments: ['f-new'], images: [], names: { 'f-new': 'Notes' } },
    })
    resolveFileUuids.mockResolvedValue({ 'f-new': { fid: 9, name: 'notes.txt', mime: 'text/plain', size: 5 } })

    const page = await getKbPage(EVENT, 'team-wiki/getting-started', { version: 'working-copy', withFiles: true })

    expect(page?.files).toEqual([{ uuid: 'f-new', id: 9, name: 'Notes', mime: 'text/plain', size: 5 }])
  })

  it('reads no file unless asked to', async () => {
    fetchCePage.mockResolvedValue({ ...CE_PAGE, canEdit: true })
    fetchCeWorkingCopy.mockResolvedValue(workingCopy({}, { attachments: [{ uuid: 'f-pdf' }] }))

    const page = await getKbPage(EVENT, 'team-wiki/getting-started', { version: 'working-copy' })

    expect(page).not.toHaveProperty('files')
    expect(resolveFileUuids).not.toHaveBeenCalled()
  })

  it('refuses the working copy to an account that may not write the page', async () => {
    // The draft address and `getPageForEditing` are the editing surfaces'
    // reads. A reader is refused rather than served the published body under
    // a draft address, and nothing is read on their behalf.
    liveContent.mockResolvedValue({ body: 'Live body.', fields: { description: 'Live.' } })

    await expect(getKbPage(EVENT, 'team-wiki/getting-started', { version: 'working-copy' }))
      .rejects.toMatchObject({ statusCode: 403 })
    expect(fetchCeWorkingCopy).not.toHaveBeenCalled()
    expect(liveContent).not.toHaveBeenCalled()
  })

  it('serves the body a write would hold, without the title heading', async () => {
    // The stored body carries `# <title>` — the seeded corpus and every page
    // the in-app CTA creates do. A commit takes it off, and so does every
    // serialization of the live document, so a read that kept it would offer
    // an `expect` for a block no write can match.
    const page = await getKbPage(EVENT, 'team-wiki/getting-started.md')

    expect(page!.markdown).not.toContain('# Getting started')
    expect(page!.versions).not.toHaveProperty('b-0')
    expect(page!.versions).toHaveProperty('b-1')
  })

  it('strips the heading on the draft lane too, so both reads agree', async () => {
    fetchCePage.mockResolvedValue({ ...CE_PAGE, canEdit: true })
    fetchCeWorkingCopy.mockResolvedValue(workingCopy())
    liveContent.mockResolvedValue(null)

    const published = await getKbPage(EVENT, 'team-wiki/getting-started')
    const draft = await getKbPage(EVENT, 'team-wiki/getting-started', { version: 'working-copy' })

    expect(draft!.versions).toEqual(published!.versions)
  })

  it('leaves a body carrying no title heading byte-for-byte alone', async () => {
    // Only the case that needs normalizing pays the parse: a legacy spelling
    // must not be canonicalized behind the reader's back.
    fetchCePage.mockResolvedValue({
      ...CE_PAGE,
      page: { ...CE_PAGE.page, body: 'Plain _em_ body. {#b-1}' },
    })

    const page = await getKbPage(EVENT, 'team-wiki/getting-started.md')

    expect(page!.markdown).toContain('Plain _em_ body. {#b-1}')
  })

  it('answers null for a path that resolves to no page', async () => {
    fetchCePage.mockResolvedValue(null)
    expect(await getKbPage(EVENT, 'team-wiki/missing')).toBeNull()
    expect(fetchFrontmatterSpecs).not.toHaveBeenCalled()
  })
})

/**
 * The editorial standing an agent otherwise had to infer from prose (OKB-173).
 * One source — Drupal's moderation read, under the caller's own carrier — plus
 * the sidecar of a live session the read was served from.
 */
describe('getKbPage status', () => {
  /** Drupal's answer: b-1 owes both steps, the title owes peer. */
  const BLOCKERS: ReviewBlocker[] = [
    { item: 'b-1', kind: 'removed', step: 'agent', by: [{ uid: 3, name: 'editor1', via: 'Claude' }] },
    { item: 'b-1', kind: 'removed', step: 'peer', by: [{ uid: 3, name: 'editor1' }] },
    { item: 'field:title', kind: 'renamed', step: 'peer', by: [] },
  ]

  const MODERATED: ModerationStatus = {
    nid: 7,
    moderated: true,
    state: 'draft',
    hasPublishedRevision: true,
    hasUnpublishedChanges: true,
    canPublish: true,
    mayModerate: false,
    reviewSteps: ['agent', 'peer'],
    reviewBlockers: BLOCKERS,
    publishBlockedReason: '2 change(s) are waiting for review: …',
  }

  /** Two blocks awaiting a peer sign-off, one already signed off. */
  const PENDING_META = storedSidecar({
    'b-1': { 'pending:peer': { by: [3], ok: [] } },
    'b-2': { 'pending:peer': { by: [3], ok: [] } },
    'b-3': { 'review:peer': { uid: 4, at: 1782000000 } },
  })

  beforeEach(() => {
    fetchCePage.mockReset().mockResolvedValue({ ...CE_PAGE, canEdit: true })
    fetchCeWorkingCopy.mockReset().mockResolvedValue(workingCopy({ blockMeta: '{}' }))
    fetchFrontmatterSpecs.mockReset().mockResolvedValue(SPECS)
    liveContent.mockReset().mockReturnValue(null)
    fetchModerationStatus.mockReset()
  })

  it('reports a published page with no draft as nothing to publish', async () => {
    fetchModerationStatus.mockResolvedValue({
      ...MODERATED,
      state: 'published',
      hasUnpublishedChanges: false,
      reviewBlockers: [],
      publishBlockedReason: null,
    })

    const page = await getKbPage(EVENT, 'team-wiki/getting-started', { withStatus: true })

    expect(page!.status).toEqual({ draft_exists: false, blocks_pending: 0, pending: [], can_publish: false })
    expect(fetchModerationStatus).toHaveBeenCalledWith({}, 7)
  })

  it('lists Drupal\'s blockers one to one, under the tool\'s keys', async () => {
    fetchModerationStatus.mockResolvedValue(MODERATED)

    const page = await getKbPage(EVENT, 'team-wiki/getting-started', {
      version: 'working-copy',
      withStatus: true,
    })

    expect(page!.status).toEqual({
      draft_exists: true,
      blocks_pending: 2,
      pending: [
        { block: 'b-1', change: 'removed', by: [{ uid: 3, name: 'editor1', via: 'Claude' }], step: 'agent' },
        { block: 'b-1', change: 'removed', by: [{ uid: 3, name: 'editor1' }], step: 'peer' },
        { block: 'field:title', change: 'renamed', by: [], step: 'peer' },
      ],
      can_publish: false,
    })
  })

  it('answers a published read from the status alone, without reading the working copy', async () => {
    fetchModerationStatus.mockResolvedValue(MODERATED)

    const page = await getKbPage(EVENT, 'team-wiki/getting-started', { withStatus: true })

    expect(page!.status!.blocks_pending).toBe(2)
    expect(fetchCeWorkingCopy).not.toHaveBeenCalled()
  })

  it('answers for the live session a read was served from', async () => {
    // A published page owing nothing, and an agent's write the session holds
    // but no checkpoint has written yet.
    fetchModerationStatus.mockResolvedValue({
      ...MODERATED,
      state: 'published',
      hasUnpublishedChanges: false,
      reviewSteps: ['peer'],
      reviewBlockers: [],
      publishBlockedReason: null,
    })
    liveContent.mockResolvedValue({
      body: 'Live body.',
      fields: {},
      uncommitted: true,
      blockMeta: parseBlockMeta(PENDING_META),
    })

    const page = await getKbPage(EVENT, 'team-wiki/getting-started', {
      version: 'working-copy',
      withStatus: true,
    })

    expect(page!.status).toEqual({
      draft_exists: true,
      blocks_pending: 2,
      pending: [
        { block: 'b-1', change: 'changed', by: [{ uid: 3 }], step: 'peer' },
        { block: 'b-2', change: 'changed', by: [{ uid: 3 }], step: 'peer' },
      ],
      can_publish: false,
    })
  })

  it('keeps Drupal\'s entry for an item the live session holds nothing about', async () => {
    fetchModerationStatus.mockResolvedValue(MODERATED)
    liveContent.mockResolvedValue({
      body: 'Live body.',
      fields: {},
      uncommitted: false,
      blockMeta: { 'b-1': { 'review:peer': { uid: 4, at: 1782000000 } } },
    })

    const page = await getKbPage(EVENT, 'team-wiki/getting-started', {
      version: 'working-copy',
      withStatus: true,
    })

    // The session signed b-1 off ahead of the checkpoint; the title it has no
    // entry for still owes what Drupal says.
    expect(page!.status!.pending).toEqual([
      { block: 'field:title', change: 'renamed', by: [], step: 'peer' },
    ])
  })

  it('names a frontmatter field the session holds as a changed field item', async () => {
    fetchModerationStatus.mockResolvedValue({
      ...MODERATED,
      state: 'published',
      hasUnpublishedChanges: false,
      reviewSteps: ['agent'],
      reviewBlockers: [],
      publishBlockedReason: null,
    })
    liveContent.mockResolvedValue({
      body: 'Live body.',
      fields: {},
      uncommitted: true,
      blockMeta: { 'field:description': { 'pending:agent': { by: [3], ok: [] } } },
    })

    const page = await getKbPage(EVENT, 'team-wiki/getting-started', {
      version: 'working-copy',
      withStatus: true,
    })

    expect(page!.status!.pending).toEqual([
      { block: 'field:description', change: 'changed', by: [{ uid: 3 }], step: 'agent' },
    ])
  })

  it('keeps Drupal\'s answer for a never-published page a session edits', async () => {
    fetchModerationStatus.mockResolvedValue({
      ...MODERATED,
      state: 'draft',
      hasPublishedRevision: false,
      hasUnpublishedChanges: false,
    })
    liveContent.mockResolvedValue({ body: 'Live body.', fields: {}, uncommitted: true, blockMeta: {} })

    const page = await getKbPage(EVENT, 'team-wiki/getting-started', {
      version: 'working-copy',
      withStatus: true,
    })

    expect(page!.status!.draft_exists).toBe(false)
  })

  it('reports a draft nothing holds up as ready to publish', async () => {
    fetchModerationStatus.mockResolvedValue({ ...MODERATED, reviewBlockers: [], publishBlockedReason: null })

    const page = await getKbPage(EVENT, 'team-wiki/getting-started', {
      version: 'working-copy',
      withStatus: true,
    })

    expect(page!.status).toEqual({ draft_exists: true, blocks_pending: 0, pending: [], can_publish: true })
  })

  it('is the calling account\'s answer: no edit access, no status and no status read', async () => {
    fetchCePage.mockResolvedValue({ ...CE_PAGE, canEdit: false })

    const page = await getKbPage(EVENT, 'team-wiki/getting-started', { withStatus: true })

    // The moderation route is gated on the same update access `canEdit`
    // reports, so a reader is never sent into a 403.
    expect(page!.status).toBeUndefined()
    expect(fetchModerationStatus).not.toHaveBeenCalled()
  })

  it('costs nothing when the caller did not ask for it', async () => {
    await getKbPage(EVENT, 'team-wiki/getting-started')
    expect(fetchModerationStatus).not.toHaveBeenCalled()
  })

  it('leaves the field off rather than failing the read when the status is unreachable', async () => {
    fetchModerationStatus.mockRejectedValue({ statusCode: 503 })

    const page = await getKbPage(EVENT, 'team-wiki/getting-started', { withStatus: true })

    expect(page!.markdown).toContain('Body text.')
    expect(page!.status).toBeUndefined()
  })
})

/**
 * What a read serves, and what it hashes.
 *
 * A read serves the stored body and hashes its stored blocks, without a
 * parse. The versions are the `expect` contract an agent's `updateBlocks` op is
 * checked against, so they may not move for a reason nobody can see — the
 * table below is frozen, and a diff in it is a change to that contract, not a
 * test to re-bless.
 */
describe('getKbPage body projection', () => {
  /** Stored body → the body served, and the versions hashed off it. */
  const CORPUS: Record<string, { body: string, markdown: string, versions: Record<string, string> }> = {
    'a seeded title heading, taken off': {
      body: '# Getting started {#b-0}\n\nBody text. {#b-1}',
      markdown: 'Body text. {#b-1}',
      versions: { 'b-1': '42a334910219' },
    },
    'no leading heading: served byte-for-byte': {
      body: 'Plain *em* body. {#b-1}\n\n- item one\n- item two\n',
      markdown: 'Plain *em* body. {#b-1}\n\n- item one\n- item two\n',
      versions: { 'b-1': '271b411c5fc1' },
    },
    'a real `#` heading behind the title: kept, and versioned': {
      body: '# Getting started {#b-0}\n\n# A real heading {#b-1}\n\nBody. {#b-2}',
      markdown: '# A real heading {#b-1}\n\nBody. {#b-2}',
      versions: { 'b-1': 'c13808b6c26b', 'b-2': '16adc21fc3fb' },
    },
    'nothing but the title': {
      body: '# Getting started {#b-0}\n',
      markdown: '',
      versions: {},
    },
    'an empty body': {
      body: '',
      markdown: '',
      versions: {},
    },
    'a fenced block, kept whole': {
      body: '::callout{type="info" #b-9}\nBody text.\n\nSecond para.\n::\n\nAfter. {#b-1}\n',
      markdown: '::callout{type="info" #b-9}\nBody text.\n\nSecond para.\n::\n\nAfter. {#b-1}\n',
      versions: { 'b-9': 'eb8e521d41ce', 'b-1': '4057b8bad0cf' },
    },
  }

  /** The body of a served page, below its frontmatter block. */
  function bodyOf(markdown: string): string {
    return markdown.replace(/^---\n[\s\S]*?\n---\n\n?/, '')
  }

  /** A read of one stored body, split at the boundary the mappers split at. */
  async function read(stored: string) {
    fetchCePage.mockResolvedValue({
      page: { ...CE_PAGE.page, ...splitTitleHeading(stored) },
      props: { title: CE_PAGE.page.title },
    })
    fetchFrontmatterSpecs.mockResolvedValue(fieldSpecs({ properties: {} }))
    parseMarkdown.mockClear()
    return (await getKbPage(EVENT, 'team-wiki/getting-started.md'))!
  }

  beforeEach(() => {
    fetchCePage.mockReset()
    fetchCeWorkingCopy.mockReset()
    fetchFrontmatterSpecs.mockReset()
    liveContent.mockReset().mockReturnValue(null)
    fetchModerationStatus.mockReset()
  })

  for (const [name, expected] of Object.entries(CORPUS)) {
    it(`serves and versions ${name}`, async () => {
      const page = await read(expected.body)

      expect(bodyOf(page.markdown)).toBe(expected.markdown)
      expect(page.versions).toEqual(expected.versions)
    })

    it(`reads ${name} without a parse`, async () => {
      await read(expected.body)

      expect(parseMarkdown).not.toHaveBeenCalled()
    })
  }

  it('serves the body as characters, and versions the stored bytes', async () => {
    // Whoever reads here reads source — a model over MCP, a person on the
    // `.md` address — so no entity reaches them. Code keeps the stored
    // spelling. The hash is over the stored block, not over how it is served.
    const stored = 'Wiki &amp; AI, 5 &lt; 6, &lt;span&gt;x&lt;/span&gt; {#b-1}\n\n```\ncode &amp; fence\n```\n'
    const page = await read(stored)

    expect(page.markdown).toContain('Wiki & AI, 5 < 6, <span>x</span> {#b-1}')
    expect(page.markdown).toContain('code &amp; fence')
    expect(page.versions['b-1']).toBe(blockVersion('Wiki &amp; AI, 5 &lt; 6, &lt;span&gt;x&lt;/span&gt; {#b-1}'))
  })
})
