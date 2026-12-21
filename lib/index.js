/**
 * dsh-session-title-link — host half.
 *
 * Registers the `session_link` tool so the model can put a clickable session
 * URL in its replies. The URL is the same query form the browser half keeps in
 * the address bar: `<webUrl>?session=<id>&title=<title>`.
 *
 * The browser half (`lib/client.js`) owns navigation, URL sync and the copy
 * button; the host tool only reads titles and builds links, which is also the
 * shape a URL pasted into another conversation needs.
 *
 * @module dsh-session-title-link
 */

import { defineTool } from '@deepseek-ai/dsh-tools'
import z from '@deepseek-ai/schemastery'

/** Cordis plugin name; matches the id used by `cordis.patch.yml`. */
export const name = 'session-title-link'

/** Host services required by the tool. */
export const inject = ['tools', 'webApp', 'sessionQuery']

/**
 * Browser preferences projected to the Web client through `configForms`.
 * Volatile so a profile override applies without restarting the Host plugin.
 */
export const Config = z.object({
  /** Collapse every other Workspace directory when a session link is opened. */
  collapseOtherWorkspaces: z.boolean().default(true).volatile(),
})

const MAX_SEARCH_LIMIT = 20
const DEFAULT_SEARCH_LIMIT = 10

/**
 * Basename for POSIX and Windows paths without depending on the host OS.
 * @param {unknown} value - candidate path.
 * @returns {string} final path segment, or an empty string.
 */
function basenameOf(value) {
  if (typeof value !== 'string') return ''
  const trimmed = value.replace(/[\\/]+$/u, '')
  if (trimmed === '') return ''
  const parts = trimmed.split(/[\\/]+/u)
  return parts[parts.length - 1] ?? ''
}

/**
 * Build the shareable browser URL with `session` and `title` query params.
 * @param {string} baseUrl - advertised Web GUI URL (e.g. `https://example/`).
 * @param {string} sessionId - target session id.
 * @param {string | undefined} title - human-readable title; omitted when empty.
 * @returns {string} absolute URL.
 */
export function buildSessionUrl(baseUrl, sessionId, title) {
  const url = new URL(baseUrl)
  url.searchParams.set('session', sessionId)
  const cleanTitle = typeof title === 'string' ? title.replace(/\s+/gu, ' ').trim() : ''
  if (cleanTitle !== '') url.searchParams.set('title', cleanTitle)
  else url.searchParams.delete('title')
  return url.toString()
}

/**
 * Escape a markdown link label.
 * @param {string} text - raw label.
 * @returns {string} label safe inside `[...]`.
 */
function escapeMarkdownLabel(text) {
  return text.replace(/[\\[\]]/gu, '\\$&').replace(/[\r\n]+/gu, ' ')
}

/**
 * Format one session as the structured link record returned by the tool.
 * @param {string} baseUrl - advertised Web GUI URL.
 * @param {string} sessionId - target session id.
 * @param {string | undefined} title - preferred title.
 * @returns {{ sessionId: string, title: string, url: string, markdown: string }} link record.
 */
export function formatSessionLink(baseUrl, sessionId, title) {
  const cleanTitle = (typeof title === 'string' ? title.replace(/\s+/gu, ' ').trim() : '') || String(sessionId)
  const url = buildSessionUrl(baseUrl, sessionId, cleanTitle)
  return {
    sessionId: String(sessionId),
    title: cleanTitle,
    url,
    markdown: `[${escapeMarkdownLabel(cleanTitle)}](${url})`,
  }
}

/**
 * Resolve a session's latest title, falling back to its cwd basename and then
 * the raw id.
 * @param {any} sessionQuery - host session query service.
 * @param {string} sessionId - target session id.
 * @param {AbortSignal | undefined} signal - cancellation signal.
 * @returns {Promise<string>} display title.
 */
async function titleFor(sessionQuery, sessionId, signal) {
  const observation = await sessionQuery.readTitleSnapshot(sessionId, signal)
  const latest = observation?.title?.title
  if (typeof latest === 'string' && latest.trim() !== '') return latest.trim()
  return basenameOf(observation?.session?.cwd) || String(sessionId)
}

/**
 * Normalize a title observation from a batch result.
 * @param {{ value: { title?: { title?: string }, session?: { cwd?: string } } }} item - fulfilled result.
 * @param {string} sessionId - requested id.
 * @returns {string} display title.
 */
function titleFromObservation(item, sessionId) {
  const latest = item?.value?.title?.title
  if (typeof latest === 'string' && latest.trim() !== '') return latest.trim()
  return basenameOf(item?.value?.session?.cwd) || String(sessionId)
}

/**
 * Resolve one session's current title from the zero-I/O projection cache,
 * falling back to a live in-memory projection, then the cwd basename.
 * @param {any} ctx - host plugin context.
 * @param {any} header - listed Session header.
 * @returns {string} display title.
 */
function cachedTitleOf(ctx, header) {
  const cache = typeof ctx.get === 'function' ? ctx.get('sessionProjectionCache') : ctx.sessionProjectionCache
  if (cache !== undefined) {
    try {
      const snapshot = cache.cachedSnapshot(header, ['title']) ?? cache.cachedPredecessorTitle(header)
      const value = snapshot?.values?.title
      if (typeof value === 'string' && value.trim() !== '') return value.trim()
    } catch {
      // fall through to the live projection or the basename
    }
  }
  let live
  try {
    live = typeof ctx.get === 'function' ? ctx.get('sessions')?.get?.(header.id) : ctx.sessions?.get?.(header.id)
  } catch {
    live = undefined
  }
  if (live !== undefined) {
    try {
      const projections = typeof ctx.get === 'function' ? ctx.get('sessionProjections') : ctx.sessionProjections
      const snapshot = projections?.snapshot?.(live, ['title'])
      const value = snapshot?.values?.title
      if (typeof value === 'string' && value.trim() !== '') return value.trim()
    } catch {
      // fall through to the basename
    }
  }
  return basenameOf(header.cwd) || String(header.id)
}

/**
 * Title/cwd/id substring search used when the full-text session search is
 * unavailable in this deployment (e.g. its index is configured openAt: never).
 * @param {any} ctx - host plugin context.
 * @param {string} query - case-insensitive substring.
 * @param {number} limit - maximum matches.
 * @param {AbortSignal | undefined} signal - cancellation signal.
 * @returns {Promise<Array<{ header: any, title: string }>>} newest-first matches.
 */
async function searchTitlesFallback(ctx, query, limit, signal) {
  const needle = query.toLocaleLowerCase()
  const records = await ctx.sessionQuery.listSessions(signal)
  const matches = []
  for (const record of records) {
    if (signal?.aborted) signal.throwIfAborted()
    const header = record.header
    const title = cachedTitleOf(ctx, header)
    const haystacks = [title, String(header.id ?? ''), String(header.cwd ?? '')]
    if (haystacks.some(value => value.toLocaleLowerCase().includes(needle))) {
      matches.push({ header, title })
      if (matches.length >= limit) break
    }
  }
  return matches
}

/**
 * Register the session_link tool and constant helpers on the plugin context.
 * @param {any} ctx - host plugin context.
 */
export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'session_link',
    description: 'Get a clickable DeepSeek Harness Web link for a session. The link carries ?session=<id>&title=<title>; opening it selects that session, while title is only a readable label. Call with no arguments for the current session, with sessionId for another known session, or with query to search sessions by title (and by message content when the full-text index is available) and get links for the best matches. Use this whenever you refer the user to a session and include the returned markdown link or URL in your reply so the user can open it directly on phone or desktop.',
    parameters: {
      sessionId: {
        type: 'string',
        description: 'Session id to link. Defaults to the current session. Cannot be combined with query.',
      },
      query: {
        type: 'string',
        description: 'Search text matched against session titles and message content. Returns up to limit session links. Cannot be combined with sessionId.',
      },
      limit: {
        type: 'number',
        description: 'Maximum matches returned for query. Defaults to 10, clamped to 1-20.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          mode: { type: 'string', required: true, enum: ['session', 'search'] },
          note: { type: 'string' },
          links: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                sessionId: { type: 'string', required: true },
                title: { type: 'string', required: true },
                url: { type: 'string', required: true },
                markdown: { type: 'string', required: true },
                snippet: { type: 'string' },
              },
            },
          },
        },
      },
      render: (args, value) => {
        if (value.links.length === 0) {
          return [{ type: 'text', text: `No sessions matched ${JSON.stringify(args.query ?? '')}.` }]
        }
        const blocks = value.links.map(link => {
          const lines = [link.markdown, link.url]
          if (typeof link.snippet === 'string' && link.snippet !== '') lines.push(`snippet: ${link.snippet}`)
          return lines.join('\n')
        })
        if (typeof value.note === 'string' && value.note !== '') blocks.unshift(`Note: ${value.note}`)
        return [{ type: 'text', text: blocks.join('\n\n') }]
      },
    },
    async execute(args, exec) {
      if (typeof args.sessionId === 'string' && args.sessionId.trim() !== ''
        && typeof args.query === 'string' && args.query.trim() !== '') {
        throw new Error('session_link: pass either sessionId or query, not both')
      }
      const baseUrl = ctx.webApp.getAdvertisedUrl()
      const signal = exec.signal

      if (typeof args.query === 'string' && args.query.trim() !== '') {
        const query = args.query.trim()
        const rawLimit = typeof args.limit === 'number' && Number.isFinite(args.limit)
          ? Math.floor(args.limit)
          : DEFAULT_SEARCH_LIMIT
        const limit = Math.min(MAX_SEARCH_LIMIT, Math.max(1, rawLimit))
        let links
        try {
          const page = await ctx.sessionQuery.searchSessions({ query, limit }, { signal })
          const hits = (page.items ?? []).filter(hit => typeof hit.header?.id === 'string' && hit.header.id !== '')
          if (hits.length === 0) return { mode: 'search', links: [] }
          const ids = []
          for (const hit of hits) {
            const id = hit.header?.id
            if (typeof id === 'string' && id !== '' && !ids.includes(id)) ids.push(id)
          }
          const titles = new Map()
          if (ids.length > 0) {
            const observations = await ctx.sessionQuery.readTitleSnapshots(ids, signal)
            for (const item of observations) {
              if (item.status === 'fulfilled') titles.set(item.sessionId, titleFromObservation(item, item.sessionId))
            }
          }
          links = hits.map(hit => {
            const id = String(hit.header.id)
            const link = formatSessionLink(baseUrl, id, titles.get(id) || basenameOf(hit.header?.cwd) || id)
            const snippet = typeof hit.bestMatch?.snippet === 'string'
              ? hit.bestMatch.snippet.replace(/\s+/gu, ' ').trim()
              : ''
            return snippet === '' ? link : { ...link, snippet }
          })
        } catch (error) {
          if (signal?.aborted) throw error
          const matches = await searchTitlesFallback(ctx, query, limit, signal)
          links = matches.map(({ header, title }) => formatSessionLink(baseUrl, String(header.id), title))
          return {
            mode: 'search',
            links,
            note: 'Full-text session search is unavailable in this deployment; matched session titles, working directories, and ids instead.',
          }
        }
        return { mode: 'search', links }
      }

      const requested = typeof args.sessionId === 'string' && args.sessionId.trim() !== ''
        ? args.sessionId.trim()
        : undefined
      const currentId = exec.agent?.session?.id ?? exec.agent?.session?.header?.id
      const sessionId = requested ?? currentId
      if (typeof sessionId !== 'string' || sessionId === '') {
        throw new Error('session_link: no current session; pass sessionId or query')
      }
      const title = await titleFor(ctx.sessionQuery, sessionId, signal)
      return { mode: 'session', links: [formatSessionLink(baseUrl, sessionId, title)] }
    },
  }))
}
