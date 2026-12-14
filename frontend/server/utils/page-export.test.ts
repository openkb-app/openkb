import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { strFromU8, unzipSync } from 'fflate'
import type { PrintHtmlSources } from './print-html'
import { exportBundleOkf, exportPageHtml } from './page-export'
import { makeEvent } from '../test-support/h3'

/**
 * The export's access and wiring: which version renders, for whom, and which
 * URLs it fetches as the reader. The HTML itself is print-html's to pin.
 */

const fetchCePage = vi.fn()
vi.mock('./drupal', () => ({
  fetchCePage: (...args: unknown[]) => fetchCePage(...args),
  fetchFrontmatterSpecs: async () => [],
  drupalBaseUrl: () => 'http://drupal:8080',
  publicDrupalBaseUrl: () => 'https://drupal.example',
}))

const readSpace = vi.fn()
vi.mock('./spaces', () => ({
  readSpace: (...args: unknown[]) => readSpace(...args),
  listSpaceNavigation: async () => [{ slug: 'docs' }],
}))

const resolveFileUuids = vi.fn()
vi.mock('./files', () => ({
  resolveFileUuids: (...args: unknown[]) => resolveFileUuids(...args),
}))

const buildPrintHtml = vi.fn()
vi.mock('./print-html', async original => ({
  ...await original<typeof import('./print-html')>(),
  buildPrintHtml: (sources: PrintHtmlSources) => buildPrintHtml(sources),
}))

const localFetch = vi.fn(async () => new Response('css'))
vi.mock('nitropack/runtime', () => ({
  useNitroApp: () => ({ localFetch }),
}))

/** What fetchCePage answers for the page. */
function cePage(canEdit: boolean, hasDraft: boolean) {
  return { page: { nid: 7, path: '/general/probe' }, props: {}, canEdit, hasDraft }
}

/** A request with a session cookie whose own render answers `status`. */
function exportEvent(status = 200) {
  const rendered: Array<{ path: string, init: RequestInit }> = []
  const event = makeEvent(
    { 'cookie': 'SESSabc=1', 'host': 'kb.example', 'x-forwarded-proto': 'https' },
    { path: '/api/kb/general/probe.html' },
  )
  return Object.assign(event, {
    rendered,
    fetch: async (path: string, init: RequestInit) => {
      rendered.push({ path, init })
      return new Response('<html></html>', { status })
    },
  })
}

describe('exportPageHtml', () => {
  beforeEach(() => {
    fetchCePage.mockReset()
    buildPrintHtml.mockReset().mockResolvedValue('<!DOCTYPE html>')
    vi.stubEnv('DRUPAL_FRONTEND_BASE_URL', '')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('404s for a page the reader may not see', async () => {
    fetchCePage.mockResolvedValue(null)
    await expect(exportPageHtml(exportEvent(), 'general/probe', 'default')).rejects.toMatchObject({ statusCode: 404 })
  })

  it('links the configured public origin', async () => {
    vi.stubEnv('DRUPAL_FRONTEND_BASE_URL', 'https://public.example/')
    fetchCePage.mockResolvedValue(cePage(false, false))
    const event = exportEvent()
    event.node.req.headers['x-forwarded-host'] = 'kb.example'
    await exportPageHtml(event, 'general/probe', 'default')
    expect(buildPrintHtml.mock.calls[0]?.[0]).toMatchObject({ pageUrl: 'https://public.example/general/probe' })
  })

  it('links the origin a proxy forwards when none is configured', async () => {
    fetchCePage.mockResolvedValue(cePage(false, false))
    const event = exportEvent()
    event.node.req.headers['host'] = 'openkb-frontend:3000'
    event.node.req.headers['x-forwarded-host'] = 'kb.example'
    await exportPageHtml(event, 'general/probe', 'default')
    expect(buildPrintHtml.mock.calls[0]?.[0]).toMatchObject({ pageUrl: 'https://kb.example/general/probe' })
  })

  it('renders the published page as the reader, as a download', async () => {
    fetchCePage.mockResolvedValue(cePage(false, true))
    const event = exportEvent()
    expect(await exportPageHtml(event, 'general/probe', 'default')).toBe('<!DOCTYPE html>')
    expect(event.rendered[0]?.path).toBe('/general/probe')
    expect(event.rendered[0]?.init.headers).toEqual({ 'Accept': 'text/html', 'x-okb-export-render': expect.any(String) })
    expect(buildPrintHtml.mock.calls[0]?.[0]).toMatchObject({ pageUrl: 'https://kb.example/general/probe' })
    expect(event.sent).toMatchObject({
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Disposition': 'attachment; filename="probe.html"',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    })
  })

  it('names the file of an encoded page path from the decoded alias', async () => {
    fetchCePage.mockResolvedValue({ ...cePage(false, false), page: { nid: 7, path: '/general/%C3%BCber%20uns' } })
    const event = exportEvent()
    await exportPageHtml(event, 'general/über uns', 'default')
    expect(event.sent).toMatchObject({ 'Content-Disposition': 'attachment; filename="-ber-uns.html"' })
  })

  it('403s the working copy for a reader who may not edit', async () => {
    fetchCePage.mockResolvedValue(cePage(false, true))
    await expect(exportPageHtml(exportEvent(), 'general/probe', 'working-copy')).rejects.toMatchObject({ statusCode: 403 })
  })

  it('renders an editor\'s working copy from the latest version, or the page without a draft', async () => {
    fetchCePage.mockResolvedValue(cePage(true, true))
    const withDraft = exportEvent()
    await exportPageHtml(withDraft, 'general/probe', 'working-copy')
    expect(withDraft.rendered[0]?.path).toBe('/node/7/latest')

    fetchCePage.mockResolvedValue(cePage(true, false))
    const withoutDraft = exportEvent()
    await exportPageHtml(withoutDraft, 'general/probe', 'working-copy')
    expect(withoutDraft.rendered[0]?.path).toBe('/general/probe')
  })

  it('fails as unavailable when the render does not answer with the page', async () => {
    fetchCePage.mockResolvedValue(cePage(false, false))
    await expect(exportPageHtml(exportEvent(302), 'general/probe', 'default')).rejects.toMatchObject({ statusCode: 503 })
  })

  it('fetches only page files, from Drupal\'s internal address, with the reader\'s session', async () => {
    fetchCePage.mockResolvedValue(cePage(false, false))
    await exportPageHtml(exportEvent(), 'general/probe', 'default')
    const { fetchFile } = buildPrintHtml.mock.calls[0]![0] as PrintHtmlSources
    const fetched: Array<{ url: string, init: RequestInit }> = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      fetched.push({ url, init })
      return new Response('png')
    })

    expect(await fetchFile('https://remote.example/x.png')).toBeNull()
    expect(await fetchFile('https://drupal.example/user/1')).toBeNull()
    expect(await fetchFile('https://drupal.example/system/files/images/x.png')).not.toBeNull()
    expect(fetched).toHaveLength(1)
    expect(fetched[0]?.url).toBe('http://drupal:8080/system/files/images/x.png')
    expect(fetched[0]?.init).toMatchObject({ headers: { Cookie: 'SESSabc=1' }, redirect: 'manual', signal: expect.any(AbortSignal) })
    vi.unstubAllGlobals()
  })

  it('fetches its own stylesheets in process, without the reader\'s credentials', async () => {
    fetchCePage.mockResolvedValue(cePage(false, false))
    await exportPageHtml(exportEvent(), 'general/probe', 'default')
    const { fetchAsset } = buildPrintHtml.mock.calls[0]![0] as PrintHtmlSources
    await fetchAsset('/_nuxt/entry.css')
    expect(localFetch).toHaveBeenCalledWith('/_nuxt/entry.css', {
      headers: { 'Accept': 'text/css,*/*', 'Accept-Encoding': 'identity' },
    })
  })
})

describe('exportBundleOkf', () => {
  /** A space of one page using the files `u1` (twice) and `u2`; `u3` is not readable. */
  function seedSpace(sizes: [number, number], u1Url = 'https://drupal.example/system/files/images/2026-12/a%20b.png') {
    readSpace.mockResolvedValue({
      slug: 'docs',
      name: 'Docs',
      description: '',
      tree: [{ id: '1', title: 'Probe', path: '/docs/probe', draft: false, children: [] }],
    })
    fetchCePage.mockResolvedValue({
      page: {
        nid: 7,
        path: '/docs/probe',
        title: 'Probe',
        body: '::image{file="u1" alt="A"}\n::\n\n::attachment{file="u2"}\n::\n\n::attachment{file="u3"}\n::\n\n::attachment{file="u1"}\n::\n',
        blockMeta: null,
        blockMetaNames: {},
      },
      props: { frontmatter: JSON.stringify({ type: 'Page', title: 'Probe', status: 'stable' }) },
    })
    resolveFileUuids.mockResolvedValue({
      u1: { url: u1Url, name: 'a b.png', size: sizes[0] },
      u2: { url: 'https://drupal.example/system/files/attachments/2026-12/notes.md', name: 'notes.md', size: sizes[1] },
    })
  }

  beforeEach(() => {
    fetchCePage.mockReset()
    readSpace.mockReset()
    resolveFileUuids.mockReset()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  /** A download that never answers: it fails once `signal` aborts. */
  function untilAborted(signal: AbortSignal): Promise<Response> {
    if (signal.aborted) {
      return Promise.reject(signal.reason)
    }
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
  }

  it('holds each readable file once and links it relatively, downloaded as the reader', async () => {
    seedSpace([3, 4])
    const fetched: Array<{ url: string, init: RequestInit }> = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      fetched.push({ url, init })
      return new Response(url.endsWith('.png') ? 'png' : '# md')
    })

    const zip = unzipSync(await exportBundleOkf(exportEvent(), 'docs'))

    expect(Object.keys(zip).sort()).toEqual([
      'docs/files/attachments/2026-12/notes.md.txt',
      'docs/files/images/2026-12/a-b.png',
      'docs/index.md',
      'docs/probe.md',
    ])
    expect(strFromU8(zip['docs/files/images/2026-12/a-b.png']!)).toBe('png')
    const page = strFromU8(zip['docs/probe.md']!)
    expect(page).toMatch(/^---\ntype: Page\ntitle: Probe\nstatus: stable\n/)
    expect(page).toContain('src="./files/images/2026-12/a-b.png"')
    expect(page).toContain('::attachment{file="u1" href="./files/images/2026-12/a-b.png"')
    expect(page).toContain('href="./files/attachments/2026-12/notes.md.txt"')
    expect(page).toContain('::attachment{file="u3"}')
    expect(fetched.map(request => request.url).sort()).toEqual([
      'http://drupal:8080/system/files/attachments/2026-12/notes.md',
      'http://drupal:8080/system/files/images/2026-12/a%20b.png',
    ])
    expect(fetched[0]?.init).toMatchObject({ headers: { Cookie: 'SESSabc=1' } })
  })

  it('413s a bundle over the size cap before downloading a file', async () => {
    seedSpace([15 * 1024 * 1024, 15 * 1024 * 1024])
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)

    await expect(exportBundleOkf(exportEvent(), 'docs')).rejects.toMatchObject({ statusCode: 413, statusMessage: 'A bundle holds at most 25 MB' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('413s once the bytes read pass the size cap', async () => {
    seedSpace([3, 4])
    const big = new Uint8Array(15 * 1024 * 1024)
    vi.stubGlobal('fetch', async () => new Response(big))

    await expect(exportBundleOkf(exportEvent(), 'docs')).rejects.toMatchObject({ statusCode: 413 })
  })

  it('413s a file whose Content-Length passes the size cap, without reading it', async () => {
    seedSpace([3, 4])
    const cancel = vi.fn()
    vi.stubGlobal('fetch', async () => new Response(new ReadableStream({ cancel }), {
      headers: { 'Content-Length': String(30 * 1024 * 1024) },
    }))

    await expect(exportBundleOkf(exportEvent(), 'docs')).rejects.toMatchObject({ statusCode: 413 })
    expect(cancel).toHaveBeenCalled()
  })

  it('503s a file that does not download and stops the other downloads', async () => {
    seedSpace([3, 4])
    const signals: AbortSignal[] = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      signals.push(init.signal!)
      if (url.endsWith('.png')) {
        return new Response('gone', { status: 404 })
      }
      return untilAborted(init.signal!)
    })
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    await expect(exportBundleOkf(exportEvent(), 'docs')).rejects.toMatchObject({ statusCode: 503 })
    expect(signals.every(signal => signal.aborted)).toBe(true)
    expect(error).toHaveBeenCalledWith('[page-export] bundle file download answered 404: /system/files/images/2026-12/a%20b.png')
  })

  it('stops the downloads when the caller leaves', async () => {
    seedSpace([3, 4])
    const event = exportEvent()
    const signals: AbortSignal[] = []
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      signals.push(init.signal!)
      if (signals.length === 2) {
        event.node.res.emit('close')
      }
      return untilAborted(init.signal!)
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})

    await expect(exportBundleOkf(event, 'docs')).rejects.toMatchObject({ statusCode: 499 })
    expect(signals.every(signal => signal.aborted)).toBe(true)
  })

  it('stops before the downloads when the caller leaves while pages are read', async () => {
    seedSpace([3, 4])
    const event = exportEvent()
    const page = await fetchCePage()
    fetchCePage.mockImplementation(async () => {
      event.node.res.emit('close')
      return page
    })
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)

    await expect(exportBundleOkf(event, 'docs')).rejects.toMatchObject({ statusCode: 499 })
    expect(resolveFileUuids).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('504s when the downloads pass the deadline', async () => {
    seedSpace([3, 4])
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      vi.advanceTimersByTime(121_000)
      return untilAborted(init.signal!)
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})

    await expect(exportBundleOkf(exportEvent(), 'docs')).rejects.toMatchObject({ statusCode: 504 })
  })

  it('409s two pages that share a file, naming both and the file', async () => {
    readSpace.mockResolvedValue({
      slug: 'docs',
      name: 'Docs',
      description: '',
      tree: [
        { id: '1', title: 'X', path: '/docs/x', draft: false, children: [] },
        { id: '2', title: 'Old X', path: '/old/x', draft: false, children: [] },
      ],
    })
    fetchCePage.mockImplementation(async (_event: unknown, path: string) => ({
      page: { nid: 7, path, title: path, body: 'Text\n', blockMeta: null, blockMetaNames: {} },
      props: {},
    }))

    await expect(exportBundleOkf(exportEvent(), 'docs')).rejects.toMatchObject({
      statusCode: 409,
      statusMessage: 'Pages /docs/x and /old/x share the file docs/x.md',
    })
  })

  it('503s a file URL with a malformed percent-encoding', async () => {
    seedSpace([3, 4], 'https://drupal.example/system/files/images/2026-12/a%E0%A4%A.png')
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    vi.spyOn(console, 'error').mockImplementation(() => {})

    await expect(exportBundleOkf(exportEvent(), 'docs')).rejects.toMatchObject({ statusCode: 503 })
    expect(fetch).not.toHaveBeenCalled()
  })
})
