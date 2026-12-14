import type { JsonSchema } from './types'
import type { PresentPeer } from '../session-events'
import { actorLabel } from '#shared/utils/attribution'

/** Schema fragments more than one tool declares, and what is done to them. */

/**
 * How a write tool names its target. `path` is the addressable name an agent
 * already has from `getPageForEditing`/`tool_api__search_pages`; `nid` exists
 * for a caller that resolved the node some other way.
 */
export const TARGET_PROPERTIES = {
  path: { type: 'string' },
  nid: { type: 'integer' },
} as const

/**
 * A schema with the descriptions Drupal's tool manifest gives it, matched by
 * property name down through `properties` and `items`.
 */
export function withDescriptions(schema: JsonSchema, descriptions: JsonSchema): JsonSchema {
  const merged: JsonSchema = { ...schema }
  if (typeof descriptions.description === 'string') merged.description = descriptions.description
  const properties = asSchema(schema.properties)
  const described = asSchema(descriptions.properties)
  if (properties && described) {
    merged.properties = Object.fromEntries(Object.entries(properties).map(([key, property]) => {
      const entry = asSchema(described[key])
      return [key, entry && asSchema(property) ? withDescriptions(property as JsonSchema, entry) : property]
    }))
  }
  const items = asSchema(schema.items)
  const describedItems = asSchema(descriptions.items)
  if (items && describedItems) merged.items = withDescriptions(items, describedItems)
  return merged
}

/** The value as a schema object, or undefined when it is none. */
export function asSchema(value: unknown): JsonSchema | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonSchema : undefined
}

/**
 * Maps every property of a schema through `map`, leaving a schema that carries
 * no `properties` object untouched.
 */
function mapProperties(
  schema: JsonSchema,
  map: (property: unknown) => unknown,
): JsonSchema {
  const properties = schema.properties
  if (!properties || typeof properties !== 'object') return schema
  const mapped: Record<string, unknown> = {}
  for (const [key, property] of Object.entries(properties)) mapped[key] = map(property)
  return { ...schema, properties: mapped }
}

/**
 * The exposure contract without its form-rendering hints.
 *
 * `x-widget` says which widget renders a field and with what settings — rows,
 * placeholder, autocomplete match limits. That is the editor form's business
 * and it is the bulk of the schema's weight, so the tool surface drops it. What
 * Drupal accepts is untouched: types, enums, cardinality and the field set all
 * still track the frontmatter form display. The editor reads the hints from
 * `GET /openkb/schema` as before.
 */
export function withoutWidgetHints(schema: JsonSchema): JsonSchema {
  return mapProperties(schema, (property) => {
    if (!property || typeof property !== 'object') return property
    const { 'x-widget': _widget, ...rest } = property as Record<string, unknown>
    return rest
  })
}

/**
 * Turns the frontmatter exposure schema (`GET /openkb/schema`) into an output
 * schema for the projection getPageForEditing returns.
 *
 * The exposure schema is an *input* contract — the shapes Drupal accepts. The
 * projection is looser: every exposed field is always present, and an empty one
 * projects as `null` (single) or `[]` (multi), so a reader can tell "exposed
 * but empty" from "not exposed". Each property is therefore widened to also
 * accept `null`, and `required` is dropped — the field set and per-field types
 * still track the form display (place/remove a field → this schema follows),
 * only the emptiness representation is admitted.
 */
export function toProjectionSchema(schema: JsonSchema): JsonSchema {
  const { required: _required, ...rest } = schema
  return mapProperties(rest, property => ({ anyOf: [property, { type: 'null' }] }))
}

/** Who else is in the page and where, as getPageForEditing and the writes answer it. */
export const PEOPLE_SCHEMA: JsonSchema = {
  type: 'array',
  description:
    'Who else is in the page right now, and the block each one is in: the '
    + 'people waitForChanges reports joining and moving. Empty when nobody is. '
    + 'Do not rewrite a block somebody is in; insert beside it, or wait until '
    + 'they move on.',
  items: {
    type: 'object',
    properties: {
      who: {
        type: 'object',
        properties: {
          uid: { type: ['integer', 'null'] },
          name: { type: ['string', 'null'] },
          via: {
            type: ['string', 'null'],
            description: 'The agent label — set exactly when the peer is an agent.',
          },
        },
        required: ['uid', 'name', 'via'],
        additionalProperties: false,
      },
      block: { type: ['string', 'null'], description: 'The block they are in; null when in none.' },
      clientId: { type: 'integer' },
    },
    required: ['who', 'block', 'clientId'],
    additionalProperties: false,
  },
}

/** The people in a page as one line for the model; empty when nobody is there. */
export function describePeople(people: PresentPeer[]): string {
  if (people.length === 0) return ''
  const named = people.map(({ who, block }) => `${actorLabel(who.name ?? 'someone', who.via)}${block ? ` in ${block}` : ''}`)
  return `In the page now: ${named.join(', ')}. Do not rewrite a block somebody is in; insert beside it or wait.`
}

/**
 * What a write tool reports.
 *
 * One schema for both outcomes, and that is deliberate: a rejected write is
 * data the caller must act on, not a transport failure, so it comes back as a
 * validated structured result (`ok: false` plus per-field `errors`) rather
 * than as prose the agent has to parse. The MCP client validates
 * `structuredContent` against this schema whether or not the result is flagged
 * as an error, so the error shape has to live in it.
 */
export const WRITE_OUTPUT_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    ok: {
      type: 'boolean',
      description:
        'Whether your editing session took the write. The session owns '
        + 'persistence and checkpoints on its own schedule, so this is '
        + 'acceptance, not a Drupal revision. Read your work back with '
        + 'getPageForEditing, which serves the live session.',
    },
    nid: { type: 'integer' },
    entry: {
      type: 'string',
      enum: ['joined', 'started'],
      description:
        'Whether your session found a live editing session and joined it, or '
        + 'started one because nobody had the page open. It describes the '
        + 'session, which outlives this call, so later writes on it keep '
        + 'reporting what it found when it opened. While you keep working you '
        + 'stay in the page as a peer: your caret shows at the end of the block '
        + 'you last wrote, for 20 s. That reserves nothing.',
    },
    observers: {
      type: 'integer',
      description:
        'Humans connected to the document in a browser while the write was '
        + 'applied. Never counts you, and can be zero while you are still in the '
        + 'page — an agent session outlives the humans in the room. Above zero, '
        + 'keep edits small and expect blocks to move under you.',
    },
    people: PEOPLE_SCHEMA,
    applied: {
      type: 'object',
      properties: {
        fields: { type: 'array', items: { type: 'string' }, description: 'Field keys actually changed.' },
        blocks: {
          type: 'object',
          additionalProperties: { type: 'string' },
          description:
            'Block id → the version that block holds now, for every block the '
            + 'write changed. A block you replaced is under the id you named; '
            + 'a block you inserted is under the id minted for it, which is how '
            + 'you learn it. A replaced block that already held your markdown is '
            + 'in `unchanged` instead. Send one straight back as the next op\'s '
            + '`expect`: editing what you just wrote needs no read between.',
        },
        written: {
          type: 'object',
          additionalProperties: {
            type: 'object',
            properties: {
              stored: { type: 'string', description: 'The block\'s markdown as stored.' },
              textChanged: {
                type: 'boolean',
                description: 'Text you sent is not in `stored`: compare the two and rewrite the block if text is missing.',
              },
            },
            required: ['stored', 'textChanged'],
            additionalProperties: false,
          },
          description: 'Block id → what the block holds now, for every block the write wrote.',
        },
        removed: {
          type: 'array',
          items: { type: 'string' },
          description: 'Blocks you replaced with empty markdown, so the page no longer holds them.',
        },
        comment: {
          type: 'object',
          description:
            'Where a commentOnBlock message landed: the thread it is in — the '
            + 'one you named, or the one opened for it — and its own id. Send '
            + 'the thread back as `threadId` to keep answering in it. '
            + '`resolved` is true when the call resolved the thread; a resolve '
            + 'without text has no `msgId`.',
          properties: {
            threadId: { type: 'string' },
            msgId: { type: 'string' },
            resolved: { type: 'boolean' },
          },
          required: ['threadId'],
          additionalProperties: false,
        },
      },
      required: ['fields'],
      additionalProperties: false,
    },
    message: { type: 'string', description: 'Why the write was refused.' },
    warnings: {
      type: 'array',
      items: { type: 'string' },
      description:
        'What the write did not take as sent, while the rest was written: '
        + 'read-only frontmatter keys skipped, references to a page, user or '
        + 'file that does not exist here, relative links to no page. Fix '
        + 'what you meant to keep.',
    },
    unchanged: {
      type: 'array',
      items: { type: 'string' },
      description:
        'Blocks you replaced with the markdown they already held, so the write '
        + 'changed nothing in them. Not in `applied.blocks`. When nothing else '
        + 'was applied, the call is refused.',
    },
    errors: {
      type: 'object',
      additionalProperties: { type: 'array', items: { type: 'string' } },
      description: 'Per-field messages on a validation refusal. Nothing was written.',
    },
    notAccepted: {
      type: 'array',
      description:
        'Files you added that you did not upload and the page does not hold: '
        + 'they were not added; the rest of the call was. Only files you uploaded '
        + 'yourself may be added to a page. Upload the file yourself with '
        + 'tool_api__file_upload_url or tool_api__upload_attachment, then add '
        + 'the UUID that upload answers.',
      items: {
        type: 'object',
        properties: {
          list: { type: 'string', enum: ['attachments', 'images'] },
          file: { type: 'string', description: 'The file UUID.' },
        },
        required: ['list', 'file'],
        additionalProperties: false,
      },
    },
    conflicts: {
      type: 'array',
      description:
        'Ops refused because their block changed since you read it. Nothing was '
        + 'written — not even the ops that would have applied. Re-apply each '
        + 'edit to the `markdown` given here and retry with its `version` as '
        + '`expect`; no second read is needed.',
      items: {
        type: 'object',
        properties: {
          index: { type: 'integer', description: 'Which op, by position in `blocks`.' },
          id: { type: 'string', description: 'The block it named.' },
          expected: { type: 'string', description: 'The version the op sent.' },
          version: { type: 'string', description: "The block's current version." },
          markdown: { type: 'string', description: "The block's current markdown." },
        },
        required: ['index', 'id', 'expected', 'version', 'markdown'],
        additionalProperties: false,
      },
    },
  },
  required: ['ok'],
  additionalProperties: false,
}
