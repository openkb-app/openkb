/**
 * The file name a page export downloads as: the last segment of the page's
 * path, `page` without one, then the extension.
 */
export function pageExportFileName(pagePath: string, extension: 'md' | 'openkb.md' | 'html' | 'okf.zip'): string {
  return `${pageFileSlug(pagePath)}.${extension}`
}

/** The characters a file name in an export keeps: others become `-`. */
export const UNSAFE_FILE_NAME_CHARS = /[^\w.-]/g

/**
 * The last segment of a page's path as a safe file name.
 *
 * - Other characters than word characters, `.` and `-` become `-`.
 * - No leading dots: `.` and `..` must not name a folder.
 * - `page` when nothing is left.
 */
export function pageFileSlug(pagePath: string): string {
  const segment = pagePath.split('/').pop() || ''
  const slug = segment.replace(UNSAFE_FILE_NAME_CHARS, '-').replace(/^\.+/, '')
  return slug || 'page'
}

/** The OKF Markdown address of a page, from its `.md` address. */
export function okfMarkdownHref(markdownHref: string): string {
  return markdownHref.replace(/\.md$/, '.okf.md')
}

/** The OKF bundle address of a page and its subpages, from its `.md` address. */
export function okfBundleHref(markdownHref: string): string {
  return markdownHref.replace(/\.md$/, '.okf.zip')
}

/** The OpenKB Markdown export address of a page, from its `.md` address. */
export function openKbMarkdownHref(markdownHref: string): string {
  return markdownHref.replace(/\.md$/, '.openkb.md')
}
