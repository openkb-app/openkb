import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { FieldSpec } from '#shared/entity-fields'
import handler from './[...path].get'
import { makeEvent, type FakeEvent } from '../../test-support/h3'

/**
 * The one catch-all serves three shapes off a space-scoped path: the published
 * `.md`, the working-copy `…/draft.md`, and a plain JSON view. These tests pin
 * only what this layer decides — which revision each address dispatches to, and
 * that the draft suffix is told apart from a page slugged `draft`. The
 * markdown projection itself is `kb-read`'s to pin.
 */

const fetchCePage = vi.fn()
const fetchCeWorkingCopy = vi.fn()
const fetchFrontmatterSpecs = vi.fn()
/** Paths ending in `/draft` that are pages of their own. */
const draftSubpages = new Set<string>()
/** Paths ending in `/draft` that are pages the account may not read. */
const hiddenDraftSubpages = new Set<string>()

vi.mock('../../utils/drupal', () => ({
  fetchCePage: (...a: unknown[]) => fetchCePage(...a),
  findKbPageByPath: async (event: unknown, path: string) => {
    if (hiddenDraftSubpages.has(path)) throw Object.assign(new Error('Forbidden'), { statusCode: 403 })
    if (path.endsWith('/draft') && !draftSubpages.has(path)) return null
    return (await fetchCePage(event, path))?.page ?? null
  },
  fetchCeWorkingCopy: (...a: unknown[]) => fetchCeWorkingCopy(...a),
  fetchFrontmatterSpecs: (...a: unknown[]) => fetchFrontmatterSpecs(...a),
}))

const exportPageHtml = vi.fn()
const exportPageMarkdown = vi.fn()
const exportBundleOkf = vi.fn()
vi.mock('../../utils/page-export', () => ({
  exportBundleOkf: (...a: unknown[]) => exportBundleOkf(...a),
  exportPageHtml: (...a: unknown[]) => exportPageHtml(...a),
  exportPageMarkdown: (...a: unknown[]) => exportPageMarkdown(...a),
}))

const liveContent = vi.fn()
vi.mock('../../utils/session-read', () => ({
  liveContent: (...a: unknown[]) => liveContent(...a),
}))

const SPECS: FieldSpec[] = [
  { key: 'type', name: 'field_kb_type', multiple: false, reference: false },
]

/** What fetchCePage answers: the mapped page beside its raw CE props. */
function cePage(page: Record<string, unknown>, canEdit = false) {
  return { page: { id: 'n-1', ...page }, props: {}, canEdit }
}

/** A read of the page address `path`. */
function event(path: string): FakeEvent {
  return makeEvent({}, { params: { path } })
}

describe('GET /api/kb/<space>/<slug>(.md|/draft.md)', () => {
  beforeEach(() => {
    fetchCePage.mockReset()
    draftSubpages.clear()
    hiddenDraftSubpages.clear()
    fetchCeWorkingCopy.mockReset()
    fetchFrontmatterSpecs.mockReset().mockResolvedValue(SPECS)
    liveContent.mockReset().mockReturnValue(null)
    exportPageHtml.mockReset().mockResolvedValue('<!DOCTYPE html>')
    exportPageMarkdown.mockReset().mockResolvedValue('---\ntype: guide\n---\n')
  })

  it('404s when the page is missing', async () => {
    fetchCePage.mockResolvedValue(null)
    await expect(handler(event('team-wiki/missing.md'))).rejects.toMatchObject({ statusCode: 404 })
  })

  it('.md → the published body as text/markdown, path stripped of the suffix', async () => {
    // The mappers split the title heading off the stored body, so the `.md`
    // this route serves — and Copy-as-Markdown with it — never carries it.
    fetchCePage.mockResolvedValue(cePage({
      nid: 7,
      path: '/team-wiki/getting-started',
      titleHeading: '# Getting started\n\n',
      body: 'Body.',
    }))

    const ev = event('team-wiki/getting-started.md')
    const md = await handler(ev) as string

    expect(ev.sent['Content-Type']).toBe('text/markdown; charset=utf-8')
    expect(md).toContain('Body.')
    expect(md).not.toContain('# Getting started')
    expect(fetchCePage).toHaveBeenCalledWith(ev, 'team-wiki/getting-started')
    expect(fetchCeWorkingCopy).not.toHaveBeenCalled()
  })

  it('serves the body as characters — the `.md` address is read as source', async () => {
    // A person opening the raw view and a model over MCP read the same page,
    // so neither is handed the entities a stored body may carry (ADR 0014).
    // The projection is kb-read's; what this pins is that the route serves it.
    fetchCePage.mockResolvedValue(cePage({
      nid: 7,
      path: '/team-wiki/getting-started',
      body: 'Wiki &amp; AI, 5 &lt; 6.',
    }))

    expect(await handler(event('team-wiki/getting-started.md')) as string)
      .toContain('Wiki & AI, 5 < 6.')
  })

  it('/draft.md → the working copy, marked with the revision header', async () => {
    const live = cePage({ nid: 7, path: '/team-wiki/getting-started', body: 'Published.' }, true)
    fetchCePage.mockResolvedValue(live)
    fetchCeWorkingCopy.mockResolvedValue(cePage({ nid: 7, path: '/team-wiki/getting-started', body: 'Draft.' }))

    const ev = event('team-wiki/getting-started/draft.md')
    const md = await handler(ev) as string

    expect(ev.sent['X-OpenKB-Revision']).toBe('working-copy')
    expect(md).toContain('Draft.')
    expect(fetchCeWorkingCopy).toHaveBeenCalledWith({}, 7, live)
  })

  it('.md → Drupal\'s frontmatter keys above the body', async () => {
    fetchCePage.mockResolvedValue({
      ...cePage({ nid: 7, path: '/team-wiki/getting-started', body: 'Body.' }),
      props: { frontmatter: JSON.stringify({ 'type': 'guide', 'title': 'Getting started', 'status': 'stable', 'x-openkb-owner': 'Ada' }) },
    })

    expect(await handler(event('team-wiki/getting-started.md'))).toBe(
      '---\ntype: guide\ntitle: Getting started\nstatus: stable\nx-openkb-owner: Ada\n---\n\nBody.',
    )
  })

  it('/draft.md → the stored draft, never the open session', async () => {
    liveContent.mockReturnValue({ body: 'Unsaved.', fields: {}, blockMeta: {} })
    fetchCePage.mockResolvedValue(cePage({ nid: 7, path: '/team-wiki/getting-started', body: 'Published.' }, true))
    fetchCeWorkingCopy.mockResolvedValue(cePage({ nid: 7, path: '/team-wiki/getting-started', body: 'Draft.' }))

    const md = await handler(event('team-wiki/getting-started/draft.md')) as string

    expect(md).toContain('Draft.')
    expect(md).not.toContain('Unsaved.')
    expect(liveContent).not.toHaveBeenCalled()
  })

  it('/draft.md → the working copy when a `draft` subpage is hidden from the account', async () => {
    hiddenDraftSubpages.add('team-wiki/getting-started/draft')
    const live = cePage({ nid: 7, path: '/team-wiki/getting-started', body: 'Published.' }, true)
    fetchCePage.mockResolvedValue(live)
    fetchCeWorkingCopy.mockResolvedValue(cePage({ nid: 7, path: '/team-wiki/getting-started', body: 'Draft.' }))

    const ev = event('team-wiki/getting-started/draft.md')
    expect(await handler(ev) as string).toContain('Draft.')
    expect(ev.sent['X-OpenKB-Revision']).toBe('working-copy')
  })

  it('/draft.md → 403 for an account that may not write the page', async () => {
    // The draft address is for the editing surfaces, so a reader is refused
    // rather than served the published body under it.
    fetchCePage.mockResolvedValue(
      cePage({ nid: 7, path: '/team-wiki/getting-started', body: 'Published.' }),
    )

    await expect(handler(event('team-wiki/getting-started/draft.md')))
      .rejects.toMatchObject({ statusCode: 403 })
    expect(fetchCeWorkingCopy).not.toHaveBeenCalled()
  })

  it('non-.md → a JSON view addressed by path, no frontmatter fetch', async () => {
    fetchCePage.mockResolvedValue(cePage({ nid: 7, path: '/team-wiki/getting-started', title: 'Getting started', body: 'text' }))
    const result = await handler(event('team-wiki/getting-started')) as Record<string, unknown>
    expect(result).toMatchObject({ path: '/team-wiki/getting-started', title: 'Getting started', body: 'text' })
    expect(fetchFrontmatterSpecs).not.toHaveBeenCalled()
  })

  it('a page slugged `draft` reads as a published .md, not a draft request', async () => {
    // `team-wiki/draft.md` strips to `team-wiki` (no slash) → published branch.
    fetchCePage.mockResolvedValue(cePage({ nid: 9, path: '/team-wiki/draft', body: 'Body.' }))
    const ev = event('team-wiki/draft.md')
    await handler(ev)
    expect(fetchCePage).toHaveBeenCalledWith(ev, 'team-wiki/draft')
    expect(fetchCeWorkingCopy).not.toHaveBeenCalled()
  })

  it('a subpage titled `Draft` reads as a published page, not its parent\'s working copy', async () => {
    draftSubpages.add('team-wiki/guide/draft')
    fetchCePage.mockResolvedValue(cePage({ nid: 9, path: '/team-wiki/guide/draft', body: 'Subpage.' }, true))

    const md = event('team-wiki/guide/draft.md')
    expect(await handler(md) as string).toContain('Subpage.')
    expect(md.sent['X-OpenKB-Revision']).toBeUndefined()
    expect(fetchCeWorkingCopy).not.toHaveBeenCalled()

    const html = event('team-wiki/guide/draft.html')
    await handler(html)
    expect(exportPageHtml).toHaveBeenCalledWith(html, 'team-wiki/guide/draft', 'default')
  })

  it('.html and /draft.html → the print HTML of the published page and of the working copy', async () => {
    const published = event('team-wiki/getting-started.html')
    expect(await handler(published)).toBe('<!DOCTYPE html>')
    expect(exportPageHtml).toHaveBeenCalledWith(published, 'team-wiki/getting-started', 'default')

    const draft = event('team-wiki/getting-started/draft.html')
    await handler(draft)
    expect(exportPageHtml).toHaveBeenCalledWith(draft, 'team-wiki/getting-started', 'working-copy')

    // A page slugged `draft`: its published HTML.
    const slugged = event('team-wiki/draft.html')
    await handler(slugged)
    expect(exportPageHtml).toHaveBeenCalledWith(slugged, 'team-wiki/draft', 'default')
  })

  it('.okf.md → the export of the published page, without block ids', async () => {
    const ev = event('team-wiki/getting-started.okf.md')
    expect(await handler(ev)).toBe('---\ntype: guide\n---\n')
    expect(exportPageMarkdown).toHaveBeenCalledWith(ev, 'team-wiki/getting-started', false)
    expect(ev.sent['Content-Type']).toBe('text/markdown; charset=utf-8')
    expect(ev.sent['Cache-Control']).toBe('private, no-store')
    expect(fetchCePage).not.toHaveBeenCalled()
  })

  it('.openkb.md → the same export with block ids', async () => {
    const ev = event('team-wiki/getting-started.openkb.md')
    await handler(ev)
    expect(exportPageMarkdown).toHaveBeenCalledWith(ev, 'team-wiki/getting-started', true)
  })

  it('.okf.zip → the OKF bundle of a space, or of a page with its subpages', async () => {
    const zip = new Uint8Array([0x50, 0x4B])
    exportBundleOkf.mockResolvedValue(zip)
    const space = event('team-wiki.okf.zip')
    expect(await handler(space)).toBe(zip)
    expect(exportBundleOkf).toHaveBeenCalledWith(space, 'team-wiki')
    const page = event('team-wiki/getting-started.okf.zip')
    await handler(page)
    expect(exportBundleOkf).toHaveBeenCalledWith(page, 'team-wiki/getting-started')
  })

  // The router hands the param over decoded, except `%2F` and `%25`.
  describe('a hand-set alias with non-ASCII characters and a space', () => {
    const page = 'team-wiki/über uns'

    beforeEach(() => {
      fetchCePage.mockResolvedValue(cePage({ nid: 7, path: `/${page}`, title: 'Über uns', body: 'Body.' }, true))
      fetchCeWorkingCopy.mockResolvedValue(cePage({ nid: 7, path: `/${page}`, body: 'Draft.' }))
      exportBundleOkf.mockReset().mockResolvedValue(new Uint8Array([0x50, 0x4B]))
    })

    it.each([
      ['.md', fetchCePage, []],
      ['/draft.md', fetchCePage, []],
      ['', fetchCePage, []],
      ['.okf.md', exportPageMarkdown, [false]],
      ['.openkb.md', exportPageMarkdown, [true]],
      ['.html', exportPageHtml, ['default']],
      ['/draft.html', exportPageHtml, ['working-copy']],
      ['.okf.zip', exportBundleOkf, []],
    ])('%s finds the page by its decoded path', async (suffix, reader, rest) => {
      const ev = event(`${page}${suffix}`)
      await handler(ev)
      expect(reader).toHaveBeenCalledWith(ev, page, ...rest)
    })
  })

  it.each([
    ['an alias holding `%`', 'team-wiki/100%25', 'team-wiki/100%'],
    ['an alias holding a literal `%2F`', 'team-wiki/a%252Fb', 'team-wiki/a%2Fb'],
  ])('%s is found by its .md', async (_name, delivered, page) => {
    fetchCePage.mockResolvedValue(cePage({ nid: 7, path: `/${page}`, body: 'Body.' }, true))
    const ev = event(`${delivered}.md`)
    await handler(ev)
    expect(fetchCePage).toHaveBeenCalledWith(ev, page)
  })

  it('an encoded `/` reads the same path as the plain request', async () => {
    const ev = event('team-wiki%2Fgetting-started%2Fdraft.md')
    fetchCePage.mockResolvedValue(cePage({ nid: 7, path: '/team-wiki/getting-started', body: 'Published.' }))
    await expect(handler(ev)).rejects.toMatchObject({ statusCode: 403 })
    expect(fetchCePage).toHaveBeenCalledWith(ev, 'team-wiki/getting-started')
  })

  it('hands dot segments on as they are, for fetchCePage to refuse', async () => {
    const ev = event('team-wiki/../user%2F1')
    fetchCePage.mockResolvedValue(null)
    await expect(handler(ev)).rejects.toMatchObject({ statusCode: 404 })
    expect(fetchCePage).toHaveBeenCalledWith(ev, 'team-wiki/../user/1')
  })
})
