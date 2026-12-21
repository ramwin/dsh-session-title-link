import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Config, apply, buildSessionUrl, formatSessionLink } from '../lib/index.js'

function makeTool(overrides = {}) {
  let registered
  const ctx = {
    tools: {
      register(tool) {
        registered = tool
      },
    },
    webApp: {
      getAdvertisedUrl: () => 'https://dsh.example/',
    },
    sessionQuery: {
      async readTitleSnapshot(id) {
        if (id === 'session-1') {
          return { session: { id, cwd: '/repo/one' }, title: { title: '复盘 DSH 链接' } }
        }
        if (id === 'session-2') {
          return { session: { id, cwd: '/repo/two' } }
        }
        throw new Error(`session not found: ${id}`)
      },
      async readTitleSnapshots(ids) {
        return ids.map((id) => id === 'session-1'
          ? { sessionId: id, status: 'fulfilled', value: { session: { id, cwd: '/repo/one' }, title: { title: '复盘 DSH 链接' } } }
          : { sessionId: id, status: 'fulfilled', value: { session: { id, cwd: '/repo/two' } } })
      },
      async searchSessions(request) {
        overrides.lastSearch = request
        return {
          items: [
            { header: { id: 'session-1', cwd: '/repo/one' }, bestMatch: { snippet: ' 关于链接的  讨论 ' } },
            { header: { id: 'session-2', cwd: '/repo/two' }, bestMatch: { snippet: '另一个' } },
          ],
        }
      },
      ...overrides.sessionQuery,
    },
  }
  apply(ctx)
  return registered
}

const signal = new AbortController().signal
const exec = (sessionId = 'session-1') => ({
  signal,
  agent: { session: { id: sessionId } },
  deferContext() {},
  concludeTurn() {},
})


test('Config exposes the collapseOtherWorkspaces preference with a true default', () => {
  const defaults = Config({})
  assert.equal(typeof defaults.collapseOtherWorkspaces.get, 'function')
  assert.equal(defaults.collapseOtherWorkspaces.get(), true)
  const disabled = Config({ collapseOtherWorkspaces: false })
  assert.equal(disabled.collapseOtherWorkspaces.get(), false)
})

test('buildSessionUrl sets session and title query parameters', () => {
  const url = buildSessionUrl('https://dsh.example/', 'session-1', '复盘 DSH & 链接')
  const parsed = new URL(url)
  assert.equal(parsed.searchParams.get('session'), 'session-1')
  assert.equal(parsed.searchParams.get('title'), '复盘 DSH & 链接')
})

test('formatSessionLink escapes the markdown label and encodes the URL', () => {
  const link = formatSessionLink('https://dsh.example/', 'session-1', 'a [b] c')
  assert.equal(link.sessionId, 'session-1')
  assert.equal(link.title, 'a [b] c')
  assert.match(link.markdown, /^\[a \\\[b\\\] c\]\(https:\/\/dsh\.example\/\?session=session-1&title=/u)
  assert.equal(new URL(link.url).searchParams.get('title'), 'a [b] c')
})

test('session_link with no arguments links the current session', async () => {
  const tool = makeTool()
  assert.equal(tool.name, 'session_link')
  const value = await tool.execute({}, exec('session-1'))
  assert.equal(value.mode, 'session')
  assert.equal(value.links.length, 1)
  assert.equal(value.links[0].sessionId, 'session-1')
  assert.equal(value.links[0].title, '复盘 DSH 链接')
  assert.equal(new URL(value.links[0].url).searchParams.get('title'), '复盘 DSH 链接')
  const rendered = tool.output.render({}, value)
  assert.match(rendered[0].text, /复盘 DSH 链接/u)
  assert.match(rendered[0].text, /session=session-1/u)
})

test('session_link with sessionId links that session and falls back to cwd basename', async () => {
  const tool = makeTool()
  const value = await tool.execute({ sessionId: 'session-2' }, exec('session-1'))
  assert.equal(value.links[0].sessionId, 'session-2')
  assert.equal(value.links[0].title, 'two')
})

test('session_link rejects combining sessionId and query', async () => {
  const tool = makeTool()
  await assert.rejects(
    () => tool.execute({ sessionId: 'session-1', query: 'x' }, exec()),
    /not both/u,
  )
})

test('session_link search clamps limit and returns matching links', async () => {
  const overrides = {}
  const tool = makeTool(overrides)
  const value = await tool.execute({ query: '链接', limit: 99 }, exec())
  assert.equal(overrides.lastSearch.limit, 20)
  assert.equal(value.mode, 'search')
  assert.equal(value.links.length, 2)
  assert.equal(value.links[0].title, '复盘 DSH 链接')
  assert.equal(value.links[0].snippet, '关于链接的 讨论')
  assert.equal(value.links[1].title, 'two')
  const rendered = tool.output.render({ query: '链接' }, value)
  assert.match(rendered[0].text, /snippet: 关于链接的 讨论/u)
})

test('session_link search returns an empty list and renders a clear message', async () => {
  const tool = makeTool({ sessionQuery: { searchSessions: async () => ({ items: [] }) } })
  const value = await tool.execute({ query: 'nothing' }, exec())
  assert.deepEqual(value, { mode: 'search', links: [] })
  const rendered = tool.output.render({ query: 'nothing' }, value)
  assert.match(rendered[0].text, /No sessions matched/u)
})

test('session_link without a current session asks for sessionId or query', async () => {
  const tool = makeTool()
  await assert.rejects(() => tool.execute({}, { signal }), /no current session/u)
})

test('session_link search falls back to title/cwd/id matching when full-text search is disabled', async () => {
  const records = [
    { header: { id: 'session-10', cwd: '/repo/alpha' }, live: true, persisted: true },
    { header: { id: 'session-11', cwd: '/repo/beta' }, live: false, persisted: true },
  ]
  const tool = (() => {
    let registered
    const ctx = {
      tools: { register(t) { registered = t } },
      webApp: { getAdvertisedUrl: () => 'https://dsh.example/' },
      get(name) {
        if (name === 'sessionProjectionCache') {
          return {
            cachedSnapshot(header) {
              if (header.id === 'session-10') return { asOfSeq: 1, values: { title: 'Alpha 讨论' } }
              return undefined
            },
            cachedPredecessorTitle() { return undefined },
          }
        }
        return undefined
      },
      sessionQuery: {
        async readTitleSnapshot() { throw new Error('unused') },
        async searchSessions() { throw new Error('session search is disabled') },
        async listSessions() { return records },
      },
    }
    apply(ctx)
    return registered
  })()
  const value = await tool.execute({ query: 'alpha', limit: 5 }, exec())
  assert.equal(value.mode, 'search')
  assert.equal(value.links.length, 1)
  assert.equal(value.links[0].sessionId, 'session-10')
  assert.equal(value.links[0].title, 'Alpha 讨论')
  assert.match(value.note, /Full-text session search is unavailable/u)
})
