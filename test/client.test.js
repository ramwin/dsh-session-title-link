import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import vm from 'node:vm'

const here = dirname(fileURLToPath(import.meta.url))
const clientSource = readFileSync(join(here, '..', 'lib', 'client.js'), 'utf8')

const fakeReact = {
  createElement(type, props, ...children) {
    return { type, props, children }
  },
  useState(initial) {
    return [initial, () => {}]
  },
  useRef(initial) {
    return { current: initial }
  },
  useEffect() {},
}

/** Load the browser bundle with a controllable fake window/document. */
function loadClient({ href = 'https://dsh.example/' } = {}) {
  let url = new URL(href)
  const location = {
    get href() { return url.href },
    get origin() { return url.origin },
    get pathname() { return url.pathname },
    get search() { return url.search },
    get hash() { return url.hash },
  }
  const replaced = []
  const history = {
    state: { initial: true },
    replaceState(state, _title, next) {
      replaced.push(next)
      url = new URL(next, url.href)
      history.state = state
    },
  }
  const timers = new Map()
  let nextTimer = 1
  const window = {
    location,
    history,
    isSecureContext: false,
    setTimeout(fn, ms) {
      const id = nextTimer++
      timers.set(id, { fn, ms })
      return id
    },
    clearTimeout(id) { timers.delete(id) },
    __ModuleLoader__: {
      load(definition) {
        window.__definition = definition
      },
    },
  }
  const document = {
    head: { appendChild() {} },
    body: { appendChild() {} },
    querySelector() { return null },
    createElement(tag) {
      return {
        tagName: tag,
        dataset: {},
        style: {},
        textContent: '',
        setAttribute() {},
        remove() {},
        select() {},
        parentNode: { removeChild() {} },
      }
    },
    execCommand() { return true },
  }
  const context = vm.createContext({
    window, document, URL, URLSearchParams, console, Date, Promise,
    navigator: undefined,
    setTimeout: window.setTimeout,
    clearTimeout: window.clearTimeout,
  })
  vm.runInContext(clientSource, context, { filename: 'client.js' })
  const definition = window.__definition
  const module = definition.factory((name) => {
    if (name === 'react') return fakeReact
    throw new Error(`unexpected require ${name}`)
  })
  return { window, document, definition, module, replaced, timers, getUrl: () => url }
}

function makeSessions(initialState) {
  let state = initialState
  const listeners = new Set()
  return {
    list: {
      getSnapshot: () => state,
      subscribe(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    },
    set(next) {
      state = next
      for (const listener of [...listeners]) listener()
    },
    get listeners() { return listeners },
  }
}

const session = (id, title, mainView = 0) => ({
  id,
  title,
  displayTitle: title,
  retainedBy: mainView > 0 ? { mainView } : {},
})

/** Run scheduled timers at or below maxMs (earliest first), including follow-up timers. */
function runTimers(timers, maxMs = 0) {
  for (let guard = 0; guard < 100; guard += 1) {
    const due = [...timers.entries()].filter(([, entry]) => entry.ms <= maxMs).sort((a, b) => a[1].ms - b[1].ms)
    if (due.length === 0) return
    const [id, entry] = due[0]
    timers.delete(id)
    entry.fn()
  }
}

test('builds query URLs while preserving token and fragment', () => {
  const { module, window } = loadClient({ href: 'https://dsh.example/?token=abc#frag' })
  const { buildSessionUrl } = module.__test
  const url = buildSessionUrl(window.location.href, 'session-1', '复盘 DSH')
  assert.equal(url.searchParams.get('token'), 'abc')
  assert.equal(url.searchParams.get('session'), 'session-1')
  assert.equal(url.searchParams.get('title'), '复盘 DSH')
  assert.equal(url.hash, '#frag')
})

test('removing the session drops both session and title', () => {
  const { module } = loadClient({ href: 'https://dsh.example/?token=abc&session=x&title=y' })
  const { buildSessionUrl } = module.__test
  const url = buildSessionUrl('https://dsh.example/?token=abc&session=x&title=y', undefined, undefined)
  assert.equal(url.searchParams.get('session'), null)
  assert.equal(url.searchParams.get('title'), null)
  assert.equal(url.searchParams.get('token'), 'abc')
})

test('sync writes session and title from the main-view session', () => {
  const { module, replaced, getUrl } = loadClient({ href: 'https://dsh.example/?token=abc' })
  const { installUrlSync } = module.__test
  const sessions = makeSessions({
    phase: 'ready',
    ids: ['session-1'],
    byId: { 'session-1': session('session-1', '我的会话', 1) },
  })
  const cleanup = installUrlSync({ sessions, uiWorkspace: { openSession() {} }, layout: {} })
  assert.equal(getUrl().searchParams.get('session'), 'session-1')
  assert.equal(getUrl().searchParams.get('title'), '我的会话')
  assert.equal(getUrl().searchParams.get('token'), 'abc')
  assert.equal(replaced.length, 1)

  sessions.set({
    phase: 'ready',
    ids: ['session-1', 'session-2'],
    byId: {
      'session-1': session('session-1', '我的会话', 0),
      'session-2': session('session-2', '新会话', 1),
    },
  })
  assert.equal(getUrl().searchParams.get('session'), 'session-2')
  assert.equal(getUrl().searchParams.get('title'), '新会话')
  cleanup()
  assert.equal(sessions.listeners.size, 0)
})

test('deep link waits for the catalog then opens the target once', () => {
  const { module, getUrl, timers } = loadClient({
    href: 'https://dsh.example/?session=session-2&token=abc',
  })
  const timersRef = { timers }
  const { installUrlSync } = module.__test
  const opened = []
  let navigationAborted = 0
  const sessions = makeSessions({ phase: 'loading', ids: [], byId: {} })
  const cleanup = installUrlSync({
    sessions,
    layout: { beginNavigation() { navigationAborted++ } },
    uiWorkspace: {
      openSession(id) {
        opened.push(id)
        const state = sessions.list.getSnapshot()
        sessions.set({
          ...state,
          byId: { ...state.byId, [id]: session(id, '会话二', 1) },
        })
      },
    },
  })
  // Still loading: the requested URL stays untouched.
  assert.equal(getUrl().searchParams.get('session'), 'session-2')
  assert.equal(opened.length, 0)

  sessions.set({
    phase: 'ready',
    ids: ['session-1', 'session-2'],
    byId: {
      'session-1': session('session-1', '会话一', 1),
      'session-2': session('session-2', '会话二', 0),
    },
  })
  // The open is deferred out of the list notification (outer restore safety).
  assert.deepEqual(opened, [])
  assert.equal(getUrl().searchParams.get('session'), 'session-2')
  runTimers(timersRef.timers)
  assert.deepEqual(opened, ['session-2'])
  assert.equal(navigationAborted, 1)
  assert.equal(getUrl().searchParams.get('session'), 'session-2')
  assert.equal(getUrl().searchParams.get('title'), '会话二')
  assert.equal(getUrl().searchParams.get('token'), 'abc')
  cleanup()
})

test('deep link retries until the target appears in the catalog', () => {
  const { module, timers, getUrl } = loadClient({
    href: 'https://dsh.example/?session=session-2&token=abc',
  })
  const { installUrlSync } = module.__test
  const opened = []
  const sessions = makeSessions({
    phase: 'ready',
    ids: ['session-1'],
    byId: { 'session-1': session('session-1', '会话一', 1) },
  })
  const cleanup = installUrlSync({
    sessions,
    layout: { beginNavigation() {} },
    uiWorkspace: {
      openSession(id) {
        opened.push(id)
        const current = sessions.list.getSnapshot()
        sessions.set({
          ...current,
          byId: {
            ...current.byId,
            'session-1': session('session-1', '会话一', 0),
            [id]: session(id, '会话二', 1),
          },
        })
      },
    },
  })
  assert.equal(opened.length, 0)
  assert.equal(timers.size, 1)
  assert.equal(getUrl().searchParams.get('session'), 'session-2')

  const state = sessions.list.getSnapshot()
  sessions.set({
    ...state,
    ids: [...state.ids, 'session-2'],
    byId: { ...state.byId, 'session-2': session('session-2', '会话二', 0) },
  })
  // The scheduled retry fires, then the deferred open runs in its own task.
  runTimers(timers, 200)
  runTimers(timers, 0)
  assert.deepEqual(opened, ['session-2'])
  assert.equal(getUrl().searchParams.get('session'), 'session-2')
  cleanup()
})

test('unknown deep link times out, warns, and falls back to the current session', () => {
  const { module, timers, getUrl } = loadClient({
    href: 'https://dsh.example/?session=missing',
  })
  const { installUrlSync } = module.__test
  const originalWarn = console.warn
  const warnings = []
  console.warn = (message) => { warnings.push(String(message)) }
  const originalNow = Date.now
  let now = 1000
  Date.now = () => now
  try {
    const sessions = makeSessions({
      phase: 'ready',
      ids: ['session-1'],
      byId: { 'session-1': session('session-1', '会话一', 1) },
    })
    const cleanup = installUrlSync({
      sessions,
      uiWorkspace: { openSession() {} },
      layout: {},
    })
    assert.equal(getUrl().searchParams.get('session'), 'missing')
    const [timerId] = [...timers.keys()]
    const run = timers.get(timerId).fn
    timers.delete(timerId)
    now += 20000
    run()
    assert.equal(warnings.some(w => w.includes('missing')), true)
    assert.equal(getUrl().searchParams.get('session'), 'session-1')
    assert.equal(getUrl().searchParams.get('title'), '会话一')
    cleanup()
  } finally {
    Date.now = originalNow
    console.warn = originalWarn
  }
})

test('removing the main-view session clears session and title from the URL', () => {
  const { module, getUrl } = loadClient({ href: 'https://dsh.example/?token=abc' })
  const { installUrlSync } = module.__test
  const sessions = makeSessions({
    phase: 'ready',
    ids: ['session-1'],
    byId: { 'session-1': session('session-1', '会话一', 1) },
  })
  let cleanup
  cleanup = installUrlSync({ sessions, uiWorkspace: { openSession() {} }, layout: {} })
  assert.equal(getUrl().searchParams.get('session'), 'session-1')
  sessions.set({
    phase: 'ready',
    ids: ['session-1'],
    byId: { 'session-1': session('session-1', '会话一', 0) },
  })
  assert.equal(getUrl().searchParams.get('session'), null)
  assert.equal(getUrl().searchParams.get('title'), null)
  assert.equal(getUrl().searchParams.get('token'), 'abc')
  cleanup()
})

test('copy button computes a share URL from the session summary', () => {
  const { module, getUrl } = loadClient({ href: 'https://dsh.example/?token=abc' })
  const { shareUrlFor } = module.__test
  const href = shareUrlFor('session-9', { id: 'session-9', title: '标题', displayTitle: '标题' })
  const url = new URL(href)
  assert.equal(url.searchParams.get('session'), 'session-9')
  assert.equal(url.searchParams.get('title'), '标题')
  assert.equal(url.searchParams.get('token'), 'abc')
  assert.equal(getUrl().searchParams.get('session'), null)
})


/** Live-ish Workspace browsing view store backed by a plain snapshot. */
function makeWorkspaceStore({ groupBy = 'workspace', groupExpansion = {} } = {}) {
  let state = {
    groupBy,
    orderBy: 'updated',
    groupExpansion: { ...groupExpansion },
    sessionOrderByAccount: {},
  }
  const calls = []
  const actions = {
    setGroupExpanded(key, expanded) {
      calls.push([key, expanded])
      state = { ...state, groupExpansion: { ...state.groupExpansion, [key]: expanded } }
    },
  }
  return {
    getSnapshot: () => state,
    actions,
    calls,
    get state() { return state },
  }
}

function focusContext({ store, workspaces, configForms } = {}) {
  return {
    slots: { entries: () => [{ store: { create: () => store } }] },
    workspaces: { list: { getSnapshot: () => workspaces } },
    ...(configForms === undefined ? {} : { configForms }),
  }
}

const workspaceItems = [
  { workspaceId: 'w1', path: '/repo/one', sessionIds: ['s1'] },
  { workspaceId: 'w2', path: '/repo/two', sessionIds: ['s2'] },
  { workspaceId: 'w3', path: '/repo/three', sessionIds: ['s3'] },
]

test('focus collapses every other Workspace and expands the target group', () => {
  const { module } = loadClient()
  const { focusWorkspaceGroup } = module.__test
  const store = makeWorkspaceStore({ groupExpansion: { w1: true, w2: true, w3: true, '': true } })
  const ctx = focusContext({
    store,
    workspaces: { phase: 'ready', items: workspaceItems },
  })
  assert.equal(focusWorkspaceGroup(ctx, 's2'), true)
  assert.deepEqual(store.state.groupExpansion, { w1: false, w2: true, w3: false, '': false })
  const calls = store.calls.length
  assert.equal(focusWorkspaceGroup(ctx, 's2'), true)
  assert.equal(store.calls.length, calls)
})

test('focus expands ancestors in Workspace Tree mode and collapses siblings', () => {
  const { module } = loadClient()
  const { focusWorkspaceGroup } = module.__test
  const items = [
    { workspaceId: 'root', path: '/repo', sessionIds: [] },
    { workspaceId: 'mid', path: '/repo/work', sessionIds: [] },
    { workspaceId: 'leaf', path: '/repo/work/proj', sessionIds: ['s3'] },
    { workspaceId: 'sibling', path: '/repo/other', sessionIds: ['s4'] },
  ]
  const store = makeWorkspaceStore({
    groupBy: 'workspace-tree',
    groupExpansion: { root: true, mid: true, leaf: true, sibling: true, '': true },
  })
  const ctx = focusContext({ store, workspaces: { phase: 'ready', items } })
  assert.equal(focusWorkspaceGroup(ctx, 's3'), true)
  assert.deepEqual(store.state.groupExpansion, {
    root: true, mid: true, leaf: true, sibling: false, '': false,
  })
})

test('focus is a no-op in the flat list and waits while the catalog is pending', () => {
  const { module } = loadClient()
  const { focusWorkspaceGroup } = module.__test
  const flat = makeWorkspaceStore({ groupBy: 'flat', groupExpansion: {} })
  const flatCtx = focusContext({ store: flat, workspaces: { phase: 'ready', items: workspaceItems } })
  assert.equal(focusWorkspaceGroup(flatCtx, 's2'), true)
  assert.deepEqual(flat.calls, [])

  const pending = makeWorkspaceStore({ groupExpansion: { w1: true, w2: true } })
  const pendingCtx = focusContext({ store: pending, workspaces: { phase: 'pending', items: [] } })
  assert.equal(focusWorkspaceGroup(pendingCtx, 's2'), false)
  assert.deepEqual(pending.calls, [])
})

test('focus reads the collapseOtherWorkspaces setting and waits while it loads', () => {
  const { module, timers } = loadClient()
  const { collapseOtherWorkspacesSetting, createWorkspaceFocuser } = module.__test
  let snapshot = { status: 'loading' }
  const form = { getSnapshot: () => snapshot }
  const configForms = { get: () => form }
  assert.equal(collapseOtherWorkspacesSetting({ configForms }), undefined)
  snapshot = { status: 'ready', value: { collapseOtherWorkspaces: false } }
  assert.equal(collapseOtherWorkspacesSetting({ configForms }), false)
  snapshot = { status: 'ready', value: { collapseOtherWorkspaces: true } }
  assert.equal(collapseOtherWorkspacesSetting({ configForms }), true)
  assert.equal(collapseOtherWorkspacesSetting({}), true)

  snapshot = { status: 'loading' }
  const store = makeWorkspaceStore({ groupExpansion: { w1: true, w2: true } })
  const ctx = focusContext({
    store,
    workspaces: { phase: 'ready', items: workspaceItems },
    configForms,
  })
  const focuser = createWorkspaceFocuser(ctx)
  focuser.onOpened('s2')
  assert.deepEqual(store.calls, [])
  snapshot = { status: 'ready', value: { collapseOtherWorkspaces: true } }
  runTimers(timers, 200)
  assert.equal(store.state.groupExpansion.w2, true)
  assert.equal(store.state.groupExpansion.w1, false)

  snapshot = { status: 'ready', value: { collapseOtherWorkspaces: false } }
  const disabledStore = makeWorkspaceStore({ groupExpansion: { w1: true, w2: true } })
  const disabledFocuser = createWorkspaceFocuser(focusContext({
    store: disabledStore,
    workspaces: { phase: 'ready', items: workspaceItems },
    configForms,
  }))
  disabledFocuser.onOpened('s2')
  assert.deepEqual(disabledStore.calls, [])
  disabledFocuser.dispose()
  focuser.dispose()
})

test('workspace focuser retries until the Workspace catalog is ready', () => {
  const { module, timers } = loadClient()
  const { createWorkspaceFocuser } = module.__test
  const store = makeWorkspaceStore({ groupExpansion: { w1: true, w2: true, w3: true, '': true } })
  let workspaces = { phase: 'pending', items: [] }
  const ctx = {
    slots: { entries: () => [{ store: { create: () => store } }] },
    workspaces: { list: { getSnapshot: () => workspaces } },
  }
  const focuser = createWorkspaceFocuser(ctx)
  focuser.onOpened('s2')
  assert.deepEqual(store.calls, [])
  assert.equal(timers.size, 1)
  workspaces = { phase: 'ready', items: workspaceItems }
  runTimers(timers, 200)
  assert.deepEqual(store.state.groupExpansion, { w1: false, w2: true, w3: false, '': false })
  focuser.dispose()
})

test('deep link open invokes the onOpened hook with the target id', () => {
  const { module, timers } = loadClient({ href: 'https://dsh.example/?session=session-2' })
  const { installUrlSync } = module.__test
  const opened = []
  const sessions = makeSessions({
    phase: 'ready',
    ids: ['session-2'],
    byId: { 'session-2': session('session-2', '会话二', 0) },
  })
  const cleanup = installUrlSync({
    sessions,
    layout: {},
    uiWorkspace: {
      openSession(id) {
        sessions.set({
          phase: 'ready',
          ids: ['session-2'],
          byId: { 'session-2': session(id, '会话二', 1) },
        })
      },
    },
  }, undefined, (id) => opened.push(id))
  runTimers(timers)
  assert.deepEqual(opened, ['session-2'])
  cleanup()
})

test('plugin metadata and inject list stay aligned with the manifest', () => {
  const { module } = loadClient()
  assert.equal(module.name, 'dsh-session-title-link')
  assert.deepEqual([...module.inject], ['slots', 'sessions', 'uiWorkspace', 'locale', 'layout'])
})

test('apply registers style, locales, header button, and URL sync', () => {
  const { module, getUrl } = loadClient({ href: 'https://dsh.example/' })
  const effects = []
  const locales = []
  const registrations = []
  const sessions = makeSessions({
    phase: 'ready',
    ids: ['s1'],
    byId: { s1: session('s1', '会话一', 1) },
  })
  const injectedSlots = []
  const ctx = {
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') effects.push(dispose)
      return () => {}
    },
    locale: {
      bind() {
        return (key, params) => {
          if (params === undefined) return key
          return `${key}:${JSON.stringify(params)}`
        }
      },
      register(ns, lang, dict) {
        locales.push({ ns, lang, keys: Object.keys(dict).sort() })
        return () => {}
      },
    },
    slots: {
      inject(name, callback) {
        injectedSlots.push(name)
        return callback()
      },
      register(spec, component) {
        registrations.push({ spec, component })
        return () => {}
      },
    },
    sessions,
    uiWorkspace: { openSession() {} },
    layout: {},
  }
  module.apply(ctx)
  assert.equal(getUrl().searchParams.get('session'), 's1')
  assert.equal(getUrl().searchParams.get('title'), '会话一')
  assert.deepEqual(locales.map(item => item.lang), ['zh', 'en'])
  const expectedKeys = ['copied', 'copyFailed', 'copyLink', 'dismiss', 'sessionNotFound', 'sessionOpenFailed']
  assert.deepEqual(locales.map(item => item.keys), [expectedKeys, expectedKeys])
  assert.deepEqual(injectedSlots, ['conversation.session.header.actions', 'shell.overlay'])
  assert.equal(registrations.length, 2)
  assert.equal(registrations[0].spec.id, 'dsh-session-title-link.copy')
  assert.equal(registrations[0].spec.locale, 'dsh-session-title-link')
  assert.equal(typeof registrations[0].component, 'function')
  assert.equal(registrations[1].spec.id, 'dsh-session-title-link.notice')
  assert.equal(registrations[1].spec.name, 'shell.overlay')
  const injected = registrations[1].spec.inject()
  assert.equal(typeof injected.dismiss, 'function')
  assert.equal(typeof injected.hooks.notice.getSnapshot, 'function')
  for (const dispose of effects) dispose()
})

test('pending catalog still times out and reports a missing session', () => {
  const { module, timers, getUrl } = loadClient({ href: 'https://dsh.example/?session=missing' })
  const { installUrlSync } = module.__test
  const originalNow = Date.now
  let now = 0
  Date.now = () => now
  try {
    const sessions = makeSessions({ phase: 'pending', ids: [], byId: {} })
    const failures = []
    const cleanup = installUrlSync({
      sessions,
      uiWorkspace: { openSession() {} },
      layout: {},
    }, (id, reason) => failures.push([id, reason]))
    for (let i = 0; i < 80 && timers.size > 0; i += 1) {
      now += 200
      const [timerId] = [...timers.keys()]
      const entry = timers.get(timerId)
      timers.delete(timerId)
      entry.fn()
    }
    assert.deepEqual(failures, [['missing', 'missing']])
    assert.equal(getUrl().searchParams.get('session'), null)
    assert.equal(getUrl().searchParams.get('title'), null)
    cleanup()
  } finally {
    Date.now = originalNow
  }
})

test('share URL keeps a title from the current URL or falls back to the session id', () => {
  const withTitle = loadClient({ href: 'https://dsh.example/?session=session-9&title=旧标题' })
  const { shareUrlFor } = withTitle.module.__test
  const url = new URL(shareUrlFor('session-9', undefined))
  assert.equal(url.searchParams.get('session'), 'session-9')
  assert.equal(url.searchParams.get('title'), '旧标题')

  const withoutTitle = loadClient({ href: 'https://dsh.example/' })
  const fallback = new URL(withoutTitle.module.__test.shareUrlFor('session-9', undefined))
  assert.equal(fallback.searchParams.get('session'), 'session-9')
  assert.equal(fallback.searchParams.get('title'), 'session-9')
})
