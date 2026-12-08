import { DrupalJsonApiParams } from 'drupal-jsonapi-params'
import { drupalFetchWithAuth, publicDrupalBaseUrl } from './drupal'
import type { ResolvedFile } from '#shared/utils/files'

/**
 * File UUIDs → what a page file embed renders with, under the caller's own
 * carrier: core answers only the files the reader may download (ADR 0020), so
 * an unknown or unreadable UUID is simply absent.
 *
 * One request per file: JSON:API limits a filtered file collection to public
 * files and the caller's own uploads, whatever core's file access says.
 */

interface JsonApiFile {
  id: string
  attributes?: {
    drupal_internal__fid?: number
    filename?: string
    filesize?: number
    filemime?: string
    created?: string
    uri?: { url?: string }
  }
  relationships?: { uid?: { data?: { meta?: { drupal_internal__target_id?: number } } | null } }
}

interface JsonApiFileDoc {
  data?: JsonApiFile
  included?: Array<{ id: string, attributes?: { display_name?: string, name?: string } }>
}

/** A file as the server looks it up: the embed's view, plus the file ID agents ask with. */
export interface LookedUpFile extends ResolvedFile {
  /** The file ID, as Tool Belt's file tools take it. */
  fid: number
}

/** Requests to Drupal in flight at once, per call. */
const PARALLEL = 6

/** Bound on one owner lookup, ahead of an agent write. */
const OWNER_LOOKUP_TIMEOUT_MS = 10_000

/**
 * One file's JSON:API document, with its owner. Null for a file the caller
 * may not download, or that does not exist.
 */
async function fetchFileDoc(
  auth: Record<string, string>,
  uuid: string,
  init: RequestInit = {},
): Promise<JsonApiFileDoc | null> {
  const params = new DrupalJsonApiParams()
    .addInclude(['uid'])
    .addFields('file--file', ['drupal_internal__fid', 'filename', 'filesize', 'filemime', 'created', 'uri', 'uid'])
    .addFields('user--user', ['display_name'])
  const path = `/jsonapi/file/file/${uuid}?${params.getQueryString()}`
  try {
    return await drupalFetchWithAuth<JsonApiFileDoc>(auth, path, init)
  }
  catch (err) {
    const status = (err as { statusCode?: number })?.statusCode
    if (status === 403 || status === 404) return null
    throw err
  }
}

/** Runs `lookup` for each UUID, {@link PARALLEL} at a time. */
async function lookUpEach<T>(uuids: string[], lookup: (uuid: string) => Promise<T>): Promise<Array<readonly [string, T]>> {
  const found: Array<readonly [string, T]> = []
  for (let start = 0; start < uuids.length; start += PARALLEL) {
    const batch = uuids.slice(start, start + PARALLEL)
    found.push(...await Promise.all(batch.map(async uuid => [uuid, await lookup(uuid)] as const)))
  }
  return found
}

/** The file a JSON:API document describes, as the browser shows it. */
function toLookedUpFile(doc: JsonApiFileDoc | null): LookedUpFile | null {
  const file = doc?.data
  const url = file?.attributes?.uri?.url
  const fid = file?.attributes?.drupal_internal__fid
  if (!file || typeof url !== 'string' || typeof fid !== 'number') return null
  const owner = doc.included?.[0]?.attributes
  return {
    fid,
    // Root-relative to Drupal; the browser downloads from the Drupal vhost
    // with the shared session cookie.
    url: url.startsWith('/') ? `${publicDrupalBaseUrl()}${url}` : url,
    name: file.attributes?.filename ?? '',
    size: file.attributes?.filesize ?? 0,
    mime: file.attributes?.filemime ?? '',
    owner: owner?.display_name ?? owner?.name ?? null,
    created: file.attributes?.created ?? null,
  }
}

export async function resolveFileUuids(
  auth: Record<string, string>,
  uuids: string[],
): Promise<Record<string, LookedUpFile>> {
  const resolved = await lookUpEach(uuids, async uuid => toLookedUpFile(await fetchFileDoc(auth, uuid)))
  return Object.fromEntries(resolved.filter((entry): entry is readonly [string, LookedUpFile] => entry[1] !== null))
}

/**
 * File UUIDs → the uid of each file's owner. Null for a file the caller may
 * not download, or that does not exist.
 */
export async function fetchFileOwnerUids(
  auth: Record<string, string>,
  uuids: string[],
): Promise<Record<string, number | null>> {
  const owners = await lookUpEach(uuids, async (uuid) => {
    const doc = await fetchFileDoc(auth, uuid, { signal: AbortSignal.timeout(OWNER_LOOKUP_TIMEOUT_MS) })
    return doc?.data?.relationships?.uid?.data?.meta?.drupal_internal__target_id ?? null
  })
  return Object.fromEntries(owners)
}

/**
 * The CSP for our HTML pages. Frames load only from the Drupal origin, where
 * page files live; images also from the app itself, inline, and the site's
 * trusted hosts (`allowedHosts`, see {@link cspHostSources}).
 * - `frame-src` holds for every navigation of a frame, so an HTML embed cannot
 *   leave the origin that sandboxes it. `dev` adds `'self'` for the Nuxt
 *   DevTools frame.
 * - `img-src` is the browser's backstop to the tree passes, which turn a
 *   remote image into a link (`shared/utils/comark-tree.ts`).
 */
export function pageContentSecurityPolicy(dev = false, allowedHosts: readonly string[] = []): string {
  const drupal = new URL(publicDrupalBaseUrl()).origin
  const images = ['\'self\'', 'data:', 'blob:', drupal, ...cspHostSources(allowedHosts)]
  return `frame-src ${dev ? '\'self\' ' : ''}${drupal}; img-src ${images.join(' ')}`
}

/**
 * Trusted hosts as CSP sources: a bare host, so the page's own scheme applies.
 * A host that is no plain name (`example.com`, `*.example.com`) is left out,
 * so the list cannot add a directive or a scheme.
 */
export function cspHostSources(hosts: readonly string[]): string[] {
  return hosts.filter(host => /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*$/i.test(host))
}
