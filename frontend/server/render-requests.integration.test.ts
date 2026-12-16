import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { DRUPAL_URL, drupalLogin } from './test-support/drupal-session'

/**
 * The Drupal requests of one server render of a page, per page type.
 *
 * - No request is sent twice in one render: shared reads are fetched once.
 * - No page type sends more than its budget.
 * - One space read (`/openkb/spaces?outline=`) per render in a space, none
 *   where the first path segment names no space.
 * - A sign-in page sends its own page read and the reads of `/api/me`, for
 *   the site languages: no other shell read.
 * - Opening the editor: the browser's API reads send one Drupal request each.
 *
 * Runs a second copy of the built server (`.output`) with a preload that logs
 * every request to Drupal. Counts requests, never milliseconds.
 *
 * Needs the full docker stack and a production build; see
 * collaboration.integration.test.ts.
 */

const FRONTEND = fileURLToPath(new URL('..', import.meta.url))
const SERVER = join(FRONTEND, '.output/server/index.mjs')
const PRELOAD = fileURLToPath(new URL('./test-support/drupal-request-log.mjs', import.meta.url))
const PORT = 3917
const REQUEST_LINE = /^okb-drupal-request (\S+) (\S+)$/
const RESPONSE_FINISHED_LINE = 'okb-response-finished'

// The preload logs only requests to this origin, so the server talks to it alone.
const DRUPAL_BASE_URL = process.env.DRUPAL_BASE_URL ?? DRUPAL_URL

// A session cookie Drupal no longer knows. A shell read of `/api/me` asks
// Drupal for its identity (`/openkb/agent/identity`); with no cookie it does not.
const STALE_SESSION_COOKIE = 'SSESSstale=x'

// Every render reads the session's permissions.
const SITE_INFO_REQUEST = 'GET /api/site-info?_format=json'

/**
 * Page type, path of a demo page of that type, its request budget and its
 * space reads.
 *
 * The Lupus Docs pages are aliased under `/lupus-decoupled/`, which is no
 * space slug. The user guide page also reads a file and doc-link titles.
 */
const PAGES = [
  ['home', '/', 7, 0],
  ['space home', '/lupus-decoupled-docs', 9, 1],
  ['knowledge-base page', '/lupus-decoupled/get-started/first-steps', 9, 0],
  ['page under its own space slug', '/openkb-user-guide/your-first-page', 10, 1],
] as const

/**
 * Pages without the shell, and the only Drupal requests their render sends
 * for a visitor whose session expired: `/api/me` (identity, site languages)
 * and the page's own read.
 */
const ME_READS = ['GET /openkb/agent/identity', SITE_INFO_REQUEST]
const PAGES_WITHOUT_THE_SHELL = [
  ['sign-in page', '/user/login', [...ME_READS, 'GET /ce-api/user/login']],
  ['access denied', '/access-denied', ME_READS],
] as const

let server: ChildProcess
let sqliteDir: string
let logged: string[] = []
let onResponseFinished: (() => void) | undefined

/** Records one stdout line of the built server; resolves once it listens. */
function readServerLine(line: string, listening: () => void) {
  const request = REQUEST_LINE.exec(line)
  if (request) {
    logged.push(`${request[1]} ${request[2]}`)
    return
  }
  if (line === RESPONSE_FINISHED_LINE) {
    onResponseFinished?.()
    return
  }
  if (line.includes('Listening on')) {
    listening()
  }
}

/** Starts the built server with the request log and waits until it listens. */
function startServer(): Promise<void> {
  sqliteDir = mkdtempSync(join(tmpdir(), 'okb-render-requests-'))
  server = spawn(process.execPath, ['--import', PRELOAD, SERVER], {
    cwd: FRONTEND,
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(PORT),
      NITRO_PORT: String(PORT),
      NUXT_PORT: String(PORT),
      DRUPAL_BASE_URL,
      NUXT_DRUPAL_BASE_URL: DRUPAL_BASE_URL,
      NUXT_PUBLIC_DRUPAL_BASE_URL: DRUPAL_BASE_URL,
      NUXT_PUBLIC_DRUPAL_CE_DRUPAL_BASE_URL: DRUPAL_BASE_URL,
      HOCUSPOCUS_SQLITE: join(sqliteDir, 'hocuspocus.sqlite'),
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  return new Promise((resolve, reject) => {
    let buffer = ''
    server.stdout!.on('data', (chunk: Buffer) => {
      buffer += chunk.toString()
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        readServerLine(line, resolve)
      }
    })
    server.on('exit', code => reject(new Error(`built server exited with ${code}`)))
  })
}

/** The editor open's page: it embeds one file, which the editor resolves. */
const EDITOR_PAGE = '/openkb-user-guide/your-first-page'

/** The Drupal requests one server response to `path` sends, read once it finished. */
async function renderRequests(path: string, cookie: string, accept = '*/*'): Promise<string[]> {
  logged = []
  const finished = new Promise<void>((resolve) => {
    onResponseFinished = resolve
  })
  const res = await fetch(`http://127.0.0.1:${PORT}${path}`, { headers: { Cookie: cookie, Accept: accept } })
  const html = await res.text()
  expect(res.status, html.slice(0, 500)).toBe(200)
  await finished
  return logged
}

/** The requests that occur more than once, with their count. */
function repeated(requests: string[]): string[] {
  const counts = new Map<string, number>()
  for (const request of requests) {
    counts.set(request, (counts.get(request) ?? 0) + 1)
  }
  const repeatedEntries = [...counts].filter(([, count]) => count > 1)
  return repeatedEntries.map(([request, count]) => `${count}× ${request}`)
}

describe('Drupal requests of a server render', () => {
  let cookie: string

  beforeAll(async () => {
    if (!existsSync(SERVER)) {
      throw new Error(`No production build at ${SERVER}: run \`npm run build\` first.`)
    }
    await startServer()
    cookie = await drupalLogin()
  }, 60_000)

  afterAll(() => {
    server?.kill()
    if (sqliteDir) {
      rmSync(sqliteDir, { recursive: true, force: true })
    }
  })

  it.each(PAGES)('%s (%s) sends each request once, at most %i', async (_, path, budget, spaceReads) => {
    // The first render warms the server's own caches.
    await renderRequests(path, cookie)
    const requests = await renderRequests(path, cookie)
    const requestList = requests.join('\n')
    expect(requests, requestList).toContain(SITE_INFO_REQUEST)
    expect(repeated(requests), requestList).toEqual([])
    expect(requests.length, requestList).toBeLessThanOrEqual(budget)
    expect(requests.filter(request => request.includes('/openkb/spaces?outline=')).length, requestList).toBe(spaceReads)
  })

  it('an editor open sends one Drupal request per browser read', async () => {
    const ce = await (await fetch(`${DRUPAL_BASE_URL}/ce-api${EDITOR_PAGE}`, { headers: { Cookie: cookie } })).json()
    const { nid, images } = ce.content.props as { nid: number, images: { uuid: string }[] }
    const identity = await (await fetch(`${DRUPAL_BASE_URL}/openkb/agent/identity`, { headers: { Cookie: cookie } })).json()
    const { uid } = identity as { uid: number }
    const reads = [
      `/api/node/${nid}`,
      '/api/actor',
      // The own picture for the presence strip.
      `/api/drupal-ce/user/${uid}`,
      '/api/drupal/openkb/me/agents',
      '/session/token',
      `/api/files/resolve?uuids=${images.map(image => image.uuid).join(',')}`,
    ]
    // The first open warms the server's own caches.
    for (const read of reads) await renderRequests(read, cookie, 'application/json')
    const requests: string[] = []
    for (const read of reads) requests.push(...await renderRequests(read, cookie, 'application/json'))
    // Beside these, the collab socket reads the working copy.
    expect(requests.map(request => request.replace(/\?.*$/, '')), requests.join('\n')).toEqual([
      `GET /ce-api/node/${nid}`,
      'GET /openkb/agent/identity',
      `GET /ce-api/user/${uid}`,
      'GET /openkb/me/agents',
      'GET /session/token',
      ...images.map(image => `GET /jsonapi/file/file/${image.uuid}`),
    ])
  })

  it.each(PAGES_WITHOUT_THE_SHELL)('%s (%s) sends only the `/api/me` reads', async (_, path, expected) => {
    // The first render warms the server's own caches.
    await renderRequests(path, STALE_SESSION_COOKIE)
    expect(await renderRequests(path, STALE_SESSION_COOKIE)).toEqual(expected)
  })
})
