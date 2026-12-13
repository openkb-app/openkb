import { getKbPage } from '../kb-read'
import { exportPageMarkdown, okfBundleScope } from '../page-export'
import { resourceOrigin } from '../oauth-metadata'
import { pageExportFileName } from '#shared/utils/export-name'
import type { H3Event } from 'h3'
import { decode } from 'ufo'
import { answered, refused, type KbTool } from './types'

/** The export formats, as the page's Export menu offers them. */
const FORMATS = {
  'okf': { contentType: 'text/markdown', extension: 'md' },
  'openkb': { contentType: 'text/markdown', extension: 'openkb.md' },
  'html': { contentType: 'text/html', extension: 'html' },
  'okf-bundle': { contentType: 'application/zip', extension: 'okf.zip' },
} as const

type ExportFormat = keyof typeof FORMATS

/**
 * Answers the published page in one of the Export menu's formats.
 *
 * - `okf`, `openkb`: the document, made by the code its export route runs.
 * - `html`: the URL of the download. The file inlines its images and fonts,
 *   too big for an answer.
 * - `okf-bundle`: the URL of the ZIP of the page with its subpages, or of
 *   the space when `path` is a space slug.
 */
export function getPageExportTool(): KbTool {
  return {
    name: 'getPageExport',
    manifestName: 'get_page_export',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        format: { type: 'string', enum: Object.keys(FORMATS) },
      },
      required: ['path', 'format'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        format: { type: 'string', enum: Object.keys(FORMATS) },
        contentType: { type: 'string' },
        fileName: { type: 'string' },
        url: { type: 'string' },
      },
      required: ['path', 'format', 'contentType', 'fileName'],
      additionalProperties: false,
    },
    async run(args, { event }) {
      const { path, format } = args
      if (typeof path !== 'string' || path === '') {
        return refused('getPageExport requires a non-empty "path" string.')
      }
      if (typeof format !== 'string' || !(format in FORMATS)) {
        return refused(`getPageExport takes "format" as one of: ${Object.keys(FORMATS).join(', ')}.`)
      }
      const exportFormat = format as ExportFormat
      // getPageForEditing hands out the path encoded.
      const pagePath = decode(path).replace(/\.md$/, '').replace(/^\//, '')
      const answer = await pageExport(event, pagePath, exportFormat)
      if (answer === null) {
        return refused(`No published page at "${path}".`)
      }
      const { contentType, extension } = FORMATS[exportFormat]
      return answered(answer.text, {
        path: `/${pagePath}`,
        format: exportFormat,
        contentType,
        fileName: pageExportFileName(pagePath, extension),
        ...(answer.url ? { url: answer.url } : {}),
      })
    },
  }
}

/**
 * The answer text of the published page's export.
 *
 * - Null when there is none to read.
 * - A forbidden page answers like a missing one: no lookup of what exists.
 */
async function pageExport(event: H3Event, pagePath: string, format: ExportFormat): Promise<{ text: string, url?: string } | null> {
  try {
    return await exportAnswer(event, pagePath, format)
  }
  catch (err) {
    const status = (err as { statusCode?: number }).statusCode
    if (status === 403 || status === 404) {
      return null
    }
    throw err
  }
}

/** The export answer; null when the page or space is not found. */
async function exportAnswer(event: H3Event, pagePath: string, format: ExportFormat): Promise<{ text: string, url?: string } | null> {
  if (format === 'html') {
    // The page's path is a URL path, already encoded.
    const page = await getKbPage(event, pagePath)
    return page ? downloadAnswer(event, `${page.path}.html`) : null
  }
  if (format === 'okf-bundle') {
    // The space tree's paths are aliases, not encoded.
    const scope = await okfBundleScope(event, pagePath)
    if (!scope) {
      return null
    }
    const encodedPath = scope.path.split('/').map(encodeURIComponent).join('/')
    return downloadAnswer(event, `${encodedPath}.okf.zip`)
  }
  return { text: await exportPageMarkdown(event, pagePath, format === 'openkb') }
}

/** The answer naming the download at `/api/kb<file>` on the public origin; `file` is encoded. */
function downloadAnswer(event: H3Event, file: string): { text: string, url: string } {
  const url = `${resourceOrigin(event)}/api/kb${file}`
  return { text: url, url }
}
