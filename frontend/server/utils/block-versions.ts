import { createHash } from 'node:crypto'
import { serializeCommitJSON, type ProseMirrorJSON } from './commit'

/**
 * Block versions — what a block's content is, as one short string.
 *
 * A version is the sha256 of the block's stored bytes, and there is no storage
 * behind it: `getPageForEditing` derives one per block from the body it serves,
 * `updateBlocks` derives one per block from the live document.
 *
 * Drupal stores a body as comark writes it (ADR 0024), so the stored bytes and a
 * serialized document hash alike, and Drupal's
 * `\Drupal\openkb_workflow\BlockSegmenter::version()` answers the same string
 * for the same block. Both sides read the same contract fixture,
 * openkb/openkb_workflow/tests/fixtures/contracts/block-versions.json.
 *
 * Exceptions, stored as written: a body the sidecar refused or whose text it
 * would change, a site with no sidecar, a syncing import. Their blocks hash
 * differently once the session writes them.
 *
 * Segmentation mirrors `BlockSegmenter::segment()`: the body split on blank
 * lines outside code and component fences, each chunk keyed by the id it
 * carries. The only syntax either knows is where a block ends and where its
 * id sits.
 */

/** Hex characters of the sha256 a version carries. */
const VERSION_LENGTH = 12

/** A trailing `{#id}` on a text block, after a space or tab or as its whole text. */
const TRAILING_ID = /(?:^|[ \t])\{#([\w-]+)\}\s*$/

/** The `#id` shorthand closing a component fence's prop list. */
const FENCE_ID = /#([\w-]+)\}\s*$/

/** A code fence's opening or closing run: three or more backticks or tildes. */
const CODE_FENCE = /^\s*(`{3,}|~{3,})/

/**
 * The body's top-level chunks, blank-line separated.
 *
 * A blank line inside a code fence or a component fence separates nothing — the
 * block continues — so both are tracked while splitting.
 */
function chunks(markdown: string): string[] {
  const out: string[] = []
  let current: string[] = []
  const fences: number[] = []
  let code: string | null = null

  for (const line of markdown.split(/\r\n|[\r\n]/)) {
    const codeFence = CODE_FENCE.exec(line)?.[1]
    if (code === null && codeFence) {
      code = codeFence
    }
    else if (code !== null) {
      if (codeFence && codeFence[0] === code[0] && codeFence.length >= code.length && line.trim() === codeFence) code = null
    }
    else {
      // A colon run with a name opens a fence; a bare one closes the innermost
      // fence opened with the same run length.
      const fence = /^(:{2,})(\S+)?/.exec(line)
      if (fence && fence[2]) fences.push(fence[1]!.length)
      else if (fence && fences.at(-1) === fence[1]!.length) fences.pop()
    }

    if (line.trim() === '' && code === null && fences.length === 0) {
      out.push(current.join('\n'))
      current = []
      continue
    }
    current.push(line)
  }
  out.push(current.join('\n'))

  return out.map(chunk => chunk.trim()).filter(chunk => chunk !== '')
}

/** The block id a chunk carries, or null when it bears none. */
function idOf(chunk: string): string | null {
  const trailing = TRAILING_ID.exec(chunk)
  if (trailing) return trailing[1]!
  if (!chunk.startsWith('::')) return null
  const fence = FENCE_ID.exec(chunk.split('\n', 1)[0] ?? '')
  return fence ? fence[1]! : null
}

/**
 * Block id → the block's markdown, in document order, keyed by the ids it
 * carries.
 */
export function blockSegments(markdown: string): Map<string, string> {
  const blocks = new Map<string, string>()
  for (const chunk of chunks(markdown)) {
    const id = idOf(chunk)
    // A block with no id is unaddressable: no op can name it, so no op can
    // expect a version for it.
    if (id !== null) blocks.set(id, chunk)
  }
  return blocks
}

/**
 * The same, for a document tree in hand — the live session's, mid-write.
 *
 * Serialized the way a checkpoint would, so what comes out is the body a read
 * of this document serves, spelled canonically.
 */
export async function blockSegmentsOfDoc(json: ProseMirrorJSON): Promise<Map<string, string>> {
  return blockSegments(await serializeCommitJSON(json))
}

/** A block's version — the short content hash of its markdown. */
export function blockVersion(segment: string): string {
  return createHash('sha256').update(segment).digest('hex').slice(0, VERSION_LENGTH)
}

/** Block id → version: the `versions` map `getPageForEditing` serves. */
export function blockVersions(markdown: string): Record<string, string> {
  return Object.fromEntries(
    [...blockSegments(markdown)].map(([id, segment]) => [id, blockVersion(segment)]),
  )
}
