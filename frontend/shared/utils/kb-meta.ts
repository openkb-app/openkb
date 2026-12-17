/**
 * Page metadata as the CE-API delivers it, and the derivations the read page
 * renders from it.
 *
 * `custom_elements.entity_ce_display.node.kb_page.full` names each
 * frontmatter prop after its frontmatter key — `type`, `description`, `owner`,
 * `contributors`, `tags` — and renders every reference with `uuid` and a raw
 * `label`, so single and multi-value references have the one shape.
 *
 * Everything here is pure so the read page has no metadata branching of its own
 * and the shapes stay unit-testable without a Drupal round-trip.
 */

/** A referenced entity, as the CE display projects it. */
export interface CeEntityReference {
  uuid?: string
  label?: string
}

/**
 * Labels of a reference prop, in field order. A single-value field ships one
 * object rather than a list, and an item whose entity the session may not view
 * carries no label — dropped, because a blank chip claims nothing useful.
 */
export function referenceLabels(
  value: CeEntityReference[] | CeEntityReference | undefined | null,
): string[] {
  if (value === null || value === undefined) return []
  return (Array.isArray(value) ? value : [value])
    .map(item => item?.label?.trim() ?? '')
    .filter(label => label.length > 0)
}

/** Epoch milliseconds from a CE `changed` prop (Drupal ships epoch seconds). */
export function changedToMs(value: string | number | undefined | null): number | null {
  const seconds = typeof value === 'string' ? Number(value) : value
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return null
  return seconds * 1000
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const WEEK = 7 * DAY

/**
 * Coarse "last updated" label — minutes to months — in the UI language.
 *
 * Buckets come from the plain epoch difference, never from calendar fields, so
 * the server-rendered string and the hydrating client agree regardless of their
 * respective time zones.
 *
 * @param locale
 *   The UI locale, e.g. `de`.
 * @param justNow
 *   The UI's own word for under a minute ago.
 */
export function lastUpdatedLabel(ms: number | null, nowMs: number, locale: string, justNow: string): string | null {
  if (ms === null) return null
  const diff = nowMs - ms
  if (diff < MINUTE) return justNow
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  if (diff < HOUR) return rtf.format(-Math.floor(diff / MINUTE), 'minute')
  if (diff < DAY) return rtf.format(-Math.floor(diff / HOUR), 'hour')
  if (diff < WEEK) return rtf.format(-Math.floor(diff / DAY), 'day')
  if (diff < 5 * WEEK) return rtf.format(-Math.floor(diff / WEEK), 'week')
  return rtf.format(-Math.floor(diff / (30 * DAY)), 'month')
}

/** ISO date for the `title` tooltip beside a relative label. */
export function absoluteDate(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString().slice(0, 10)
}

/**
 * Date and time to the second, in UTC: names one revision among checkpoints
 * saved a moment apart. UTC so server and client render the same text.
 */
export function absoluteDateTime(ms: number | null): string | null {
  return ms === null ? null : `${new Date(ms).toISOString().slice(0, 19).replace('T', ' ')} UTC`
}

/**
 * Up to two initials for the owner avatar, from a display name. A single-word
 * name — usernames like `admin` have no surname — gives its first two
 * characters. Peer avatars spell initials differently, in
 * `#shared/utils/presence`.
 */
export function ownerInitials(name: string | undefined | null): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean)
  if (!parts.length) return ''
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase()
  return (parts[0]![0]! + parts[parts.length - 1]![0]!).toUpperCase()
}
