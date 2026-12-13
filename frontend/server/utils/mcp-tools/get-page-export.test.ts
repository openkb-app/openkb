import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createError } from 'h3'
import { getPageExportTool } from './get-page-export'
import { makeEvent } from '../../test-support/h3'

/**
 * getPageExport: which exporter each format runs, and what the answer says.
 * The documents themselves are the exporters' to pin.
 */

const exportPageMarkdown = vi.fn()
const okfBundleScope = vi.fn()
vi.mock('../page-export', () => ({
  exportPageMarkdown: (...args: unknown[]) => exportPageMarkdown(...args),
  okfBundleScope: (...args: unknown[]) => okfBundleScope(...args),
}))

const getKbPage = vi.fn()
vi.mock('../kb-read', () => ({
  getKbPage: (...args: unknown[]) => getKbPage(...args),
}))

/** Runs the tool with `args` on a fresh event. */
function run(args: Record<string, unknown>) {
  return getPageExportTool().run(args, { event: makeEvent({}) })
}

describe('getPageExport', () => {
  beforeEach(() => {
    exportPageMarkdown.mockReset().mockImplementation(async (_event: unknown, _path: string, blockIds: boolean) =>
      blockIds ? 'Body :doc[Probe]{nid="1" href="/team-wiki/probe" title="Probe"} {#b-1}' : '---\ntitle: Probe\n---\n')
    getKbPage.mockReset().mockResolvedValue({ markdown: 'Body {#b-1}', path: '/team-wiki/probe' })
    okfBundleScope.mockReset().mockImplementation((_event: unknown, path: string) => Promise.resolve({ path: `/${path}`, roots: [], meta: { title: 'Probe' } }))
  })

  it('answers OKF Markdown: the export without block ids', async () => {
    const result = await run({ path: 'team-wiki/probe', format: 'okf' })

    expect(exportPageMarkdown).toHaveBeenCalledWith(expect.anything(), 'team-wiki/probe', false)
    expect(result.text).toBe('---\ntitle: Probe\n---\n')
    expect(result.data).toEqual({
      path: '/team-wiki/probe',
      format: 'okf',
      contentType: 'text/markdown',
      fileName: 'probe.md',
    })
  })

  it('answers OKF+Blocks Markdown: the export with block ids', async () => {
    const result = await run({ path: 'team-wiki/probe.md', format: 'openkb' })

    expect(exportPageMarkdown).toHaveBeenCalledWith(expect.anything(), 'team-wiki/probe', true)
    expect(result.text).toBe('Body :doc[Probe]{nid="1" href="/team-wiki/probe" title="Probe"} {#b-1}')
    expect(result.data).toMatchObject({ format: 'openkb', fileName: 'probe.openkb.md' })
  })

  it('answers the URL of the HTML download, not the file', async () => {
    const event = makeEvent({})
    event.node.req.headers['host'] = 'openkb-frontend:3000'
    event.node.req.headers['x-forwarded-host'] = 'kb.example'
    event.node.req.headers['x-forwarded-proto'] = 'https'
    const result = await getPageExportTool().run({ path: 'team-wiki/probe', format: 'html' }, { event })

    expect(getKbPage).toHaveBeenCalledWith(expect.anything(), 'team-wiki/probe')
    expect(result.text).toBe('https://kb.example/api/kb/team-wiki/probe.html')
    expect(result.data).toEqual({
      path: '/team-wiki/probe',
      format: 'html',
      contentType: 'text/html',
      fileName: 'probe.html',
      url: 'https://kb.example/api/kb/team-wiki/probe.html',
    })
  })

  it('answers the URL of the OKF bundle of a page or a space', async () => {
    const page = await run({ path: 'team-wiki/probe', format: 'okf-bundle' })

    expect(okfBundleScope).toHaveBeenCalledWith(expect.anything(), 'team-wiki/probe')
    expect(page.text).toBe('http://localhost/api/kb/team-wiki/probe.okf.zip')
    expect(page.data).toEqual({
      path: '/team-wiki/probe',
      format: 'okf-bundle',
      contentType: 'application/zip',
      fileName: 'probe.okf.zip',
      url: 'http://localhost/api/kb/team-wiki/probe.okf.zip',
    })
    const space = await run({ path: 'team-wiki', format: 'okf-bundle' })

    expect(space.data).toMatchObject({ fileName: 'team-wiki.okf.zip', url: 'http://localhost/api/kb/team-wiki.okf.zip' })
  })

  it('refuses an unknown format', async () => {
    const result = await run({ path: 'team-wiki/probe', format: 'pdf' })

    expect(result.failed).toBe(true)
    expect(result.text).toMatch(/okf, openkb, html, okf-bundle/)
  })

  it('refuses a page the caller gets none of', async () => {
    exportPageMarkdown.mockRejectedValue(createError({ statusCode: 404 }))
    getKbPage.mockResolvedValue(null)
    okfBundleScope.mockResolvedValue(null)

    expect(await run({ path: 'team-wiki/gone', format: 'okf' })).toMatchObject({ failed: true, text: 'No published page at "team-wiki/gone".' })
    expect(await run({ path: 'team-wiki/gone', format: 'openkb' })).toMatchObject({ failed: true })
    expect(await run({ path: 'team-wiki/gone', format: 'html' })).toMatchObject({ failed: true })
    expect(await run({ path: 'team-wiki/gone', format: 'okf-bundle' })).toMatchObject({ failed: true })
  })

  it('refuses a forbidden page as it refuses a missing one', async () => {
    exportPageMarkdown.mockRejectedValue(createError({ statusCode: 403 }))
    getKbPage.mockRejectedValue(createError({ statusCode: 403 }))

    expect(await run({ path: 'team-wiki/secret', format: 'okf' })).toMatchObject({ failed: true, text: 'No published page at "team-wiki/secret".' })
    expect(await run({ path: 'team-wiki/secret', format: 'openkb' })).toMatchObject({ failed: true, text: 'No published page at "team-wiki/secret".' })
    expect(await run({ path: 'team-wiki/secret', format: 'html' })).toMatchObject({ failed: true, text: 'No published page at "team-wiki/secret".' })
  })

  it('builds the bundle URL from the matched path, segments encoded', async () => {
    okfBundleScope.mockResolvedValue({ path: '/team-wiki/über uns', roots: [], meta: { title: 'Über uns' } })
    const result = await run({ path: '/team-wiki/über uns.md', format: 'okf-bundle' })

    expect(result.data).toMatchObject({ url: 'http://localhost/api/kb/team-wiki/%C3%BCber%20uns.okf.zip' })
  })

  it('builds the HTML URL from the page path, which is encoded already', async () => {
    getKbPage.mockResolvedValue({ markdown: '', path: '/team-wiki/%C3%BCber%20uns' })
    const result = await run({ path: 'team-wiki/über uns', format: 'html' })

    expect(result.data).toMatchObject({ url: 'http://localhost/api/kb/team-wiki/%C3%BCber%20uns.html' })
  })

  it('takes the encoded path getPageForEditing hands out', async () => {
    const result = await run({ path: '/team-wiki/%C3%BCber%20uns', format: 'okf' })

    expect(exportPageMarkdown).toHaveBeenCalledWith(expect.anything(), 'team-wiki/über uns', false)
    expect(result.data).toMatchObject({ path: '/team-wiki/über uns', fileName: '-ber-uns.md' })
  })
})
