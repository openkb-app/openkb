import type { H3Event } from 'h3'
import { getKbPage, type KbPage } from '../kb-read'
import { joinWriteSession, peopleInPage } from '../agent-write'
import type { WriteSubject } from '../session-router'
import { PEOPLE_SCHEMA, toProjectionSchema } from './schemas'
import { fetchAccountNames } from '../account-names'
import { nameThreadCurrently, projectThreads, threadAccountUids, THREAD_SCHEMA } from './comment-threads'
import { answered, refused, type JsonSchema, type KbTool } from './types'

/**
 * Reads the working copy — the revision the write tools act on.
 *
 * It goes over the same read path `GET /api/kb/<path>/draft.md` uses
 * (`server/utils/kb-read.ts`), so an agent sees exactly what that endpoint
 * serves, plus the moderation standing the editor chrome renders from. The
 * published page is Drupal's own `tool_api__get_page` (ADR 0009).
 *
 * When somebody has the page open, an editor's read puts the agent in its
 * session, so people there see its avatar before it writes.
 */
export function getPageForEditingTool(frontmatterSchema: JsonSchema): KbTool {
  return {
    name: 'getPageForEditing',
    manifestName: 'get_page_for_editing',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        includeResolved: { type: 'boolean' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        title: { type: 'string' },
        // Derived from GET /openkb/schema — the exposure contract, not a
        // hardcoded field list. Tracks the frontmatter form display.
        frontmatter: toProjectionSchema(frontmatterSchema),
        markdown: {
          type: 'string',
          description:
            'The whole page: the OKF frontmatter block (type, title, description, tags, status, '
            + 'trust, sources, the other fields as `x-openkb-*`) above the body, carrying the '
            + '`{#b-…}` block ids updateBlocks writes by. To change a field, use updateFields '
            + 'with the keys of `frontmatter`.',
        },
        versions: {
          type: 'object',
          additionalProperties: { type: 'string' },
          description:
            "Block id → that block's current version. Pass one back as an "
            + 'updateBlocks `expect` to have the write refused if the block '
            + 'changed in the meantime. Ids are in any read of the page; these '
            + 'versions are in this one only.',
        },
        status: {
          type: 'object',
          description:
            'Where the page stands editorially, answered for your account. '
            + 'Present only when you may edit the page — a reader has no '
            + 'editorial standing to report — so its presence is what tells '
            + 'you the page is writable.',
          properties: {
            draft_exists: {
              type: 'boolean',
              description:
                'The working copy holds changes that are not live yet. A '
                + 'never-published page reads true in a wiki space and false '
                + 'in a moderated one.',
            },
            blocks_pending: {
              type: 'integer',
              description:
                'How many review items of the working copy wait for review — '
                + 'the count the editor shows.',
            },
            pending: {
              type: 'array',
              description:
                'Those items, one entry per review step owed. `block` is the '
                + 'sidecar key: a block id, a removed block\'s id, or '
                + '`field:<frontmatter key>` for a frontmatter field '
                + '(`field:title`, `field:description`, …). `by` lists who the step waits on; empty means '
                + 'no writer was witnessed, which an identified edit of the block '
                + 'or a sign-off by anyone who may review the page clears.',
              items: {
                type: 'object',
                properties: {
                  block: { type: 'string' },
                  change: { type: 'string', enum: ['added', 'changed', 'moved', 'removed', 'renamed'] },
                  by: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        uid: { type: 'integer' },
                        name: { type: 'string' },
                        via: { type: 'string' },
                      },
                      required: ['uid'],
                      additionalProperties: false,
                    },
                  },
                  step: { type: 'string', enum: ['agent', 'peer'] },
                },
                required: ['block', 'change', 'by', 'step'],
                additionalProperties: false,
              },
            },
            can_publish: {
              type: 'boolean',
              description:
                'Whether YOU may publish the working copy right now: you hold '
                + 'the transition, there is something to publish, and no block '
                + 'is still waiting for sign-off. Another editor\'s answer can '
                + 'differ, so state it as yours.',
            },
          },
          required: ['draft_exists', 'blocks_pending', 'pending', 'can_publish'],
          additionalProperties: false,
        },
        parent: {
          type: 'object',
          description:
            'The page this one sits under in the space\'s page tree; path "" '
            + 'and nid 0 for a top-level page.',
          properties: {
            path: { type: 'string' },
            nid: { type: 'integer' },
          },
          required: ['path', 'nid'],
          additionalProperties: false,
        },
        files: {
          type: 'array',
          description:
            'The working copy\'s files you may download: its attachments, then '
            + 'its images. A fence names a file with file="<uuid>"; to get one, '
            + 'pass its id to tool_api__file_download_url and fetch the URL it '
            + 'answers.',
          items: {
            type: 'object',
            properties: {
              uuid: { type: 'string', description: 'The file UUID, as fences name it.' },
              id: { type: 'integer', description: 'The file ID, as tool_api__file_download_url takes it.' },
              name: { type: 'string', description: 'The name of the file on this page.' },
              mime: { type: 'string' },
              size: { type: 'integer', description: 'Bytes.' },
            },
            required: ['uuid', 'id', 'name', 'mime', 'size'],
            additionalProperties: false,
          },
        },
        people: {
          ...PEOPLE_SCHEMA,
          description:
            `${PEOPLE_SCHEMA.description as string} Served, like \`status\`, `
            + 'only to an account that may edit the page; reading opens no '
            + 'editing session.',
        },
        comments: {
          type: 'array',
          description:
            'Open conversations about this page\'s blocks, oldest first '
            + '(resolved ones only with `includeResolved`). Served, like '
            + '`status`, only to an account that may edit the page. Answer one '
            + 'with commentOnBlock. A thread whose `assignee` names your account '
            + 'and your agent label was handed to you in particular — do those '
            + 'first.',
          items: THREAD_SCHEMA,
        },
      },
      required: ['path', 'title', 'frontmatter', 'markdown', 'versions', 'parent'],
      additionalProperties: false,
    },
    async run(args, { event }) {
      const path = args.path
      if (typeof path !== 'string' || path === '') {
        return refused('getPageForEditing requires a non-empty "path" string.')
      }
      let page: KbPage | null
      try {
        page = await getKbPage(event, path, {
          version: 'working-copy',
          withStatus: true,
          withComments: true,
          withFiles: true,
        })
      }
      catch (err) {
        // Every reader meets this refusal, so it names the state and the way
        // on rather than the status the read path answered with.
        if ((err as { statusCode?: number }).statusCode !== 403) throw err
        return refused(
          `This page is read-only for you: editing "${path}" needs a seat with `
          + 'write access in its space. Read it with tool_api__get_page.',
        )
      }
      if (!page) return refused(`No page found at path "${path}".`)
      const { comments, parent, nid, ...rest } = page
      const names = comments ? await fetchAccountNames(comments.flatMap(threadAccountUids)) : new Map<number, string>()
      const threads = comments
        ? projectThreads(comments.map(thread => nameThreadCurrently(thread, names)), args.includeResolved === true)
        : undefined
      const subject = { nid, name: path }
      const people = await peopleInPage(event, subject)
      // Only a page somebody has open gets the agent's avatar.
      if (people?.length) await enterPageAsPeer(event, subject)
      return answered(page.markdown, {
        ...rest,
        parent: parent ?? { path: '', nid: 0 },
        ...(threads ? { comments: threads } : {}),
        ...(people ? { people } : {}),
      })
    },
  }
}

/**
 * Joins the page's session as a peer without a caret.
 *
 * A join that fails leaves the read as it is: the agent's presence is a hint
 * to people in the page, not part of the answer.
 */
async function enterPageAsPeer(event: H3Event, subject: WriteSubject): Promise<void> {
  try {
    const { keepAlive } = await joinWriteSession(event, subject)
    keepAlive()()
  }
  catch (err) {
    console.warn('[mcp] getPageForEditing could not join the session:', (err as Error).message)
  }
}
