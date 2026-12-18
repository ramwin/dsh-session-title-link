// dsh-session-title-link — browser half (client bundle).
//
// Three jobs:
//   1. Keep the address bar in `?session=<id>&title=<title>` for the session
//      displayed in the main view, and open the session named by the `session`
//      query parameter when the page loads. Other query parameters (such as
//      `token`) and the fragment are preserved.
//   2. Add a "Copy session link" icon button to the conversation header that
//      copies the current absolute URL with both query parameters, with visible
//      copied/failed feedback.
//   3. Show a dismissible notice when a deep-linked session cannot be found.
//
// No client→host RPC is needed: links are self-contained query URLs.
window.__ModuleLoader__.load({
  id: 'dsh-session-title-link',
  factory: (require) => {
    const React = require('react');

    const NS = 'dsh-session-title-link';
    const SESSION_PARAM = 'session';
    const TITLE_PARAM = 'title';
    const DEEP_LINK_TIMEOUT_MS = 10000;
    const DEEP_LINK_RETRY_MS = 200;
    const COPIED_FLASH_MS = 1600;
    const FAILED_FLASH_MS = 2600;
    const NOTICE_HOLD_MS = 8000;

    const ZH = {
      copyLink: '复制会话链接',
      copied: '已复制链接',
      copyFailed: '复制失败，请手动复制地址栏',
      dismiss: '关闭提示',
      sessionNotFound: '找不到会话 {id}，已显示当前会话',
      sessionOpenFailed: '无法打开会话 {id}，已显示当前会话',
    };
    const EN = {
      copyLink: 'Copy session link',
      copied: 'Link copied',
      copyFailed: 'Copy failed; copy the address bar instead',
      dismiss: 'Dismiss notice',
      sessionNotFound: 'Session {id} was not found; showing the current session',
      sessionOpenFailed: 'Could not open session {id}; showing the current session',
    };

    const CSS_ID = 'dsh-session-title-link/client.css';
    const CSS = [
      '.dsh-stl-wrap{display:inline-flex;align-items:center;gap:4px;min-width:0}',
      '.dsh-stl-copy{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;flex:none;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;padding:0;line-height:1}',
      '@media (hover: hover){.dsh-stl-copy:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}}',
      '.dsh-stl-copy:active{background:var(--dsw-alias-interactive-bg-active)}',
      '.dsh-stl-copy:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}',
      '.dsh-stl-copy[data-state="copied"]{color:var(--dsw-alias-state-success-primary)}',
      '.dsh-stl-copy[data-state="failed"]{color:var(--dsw-alias-state-error-primary)}',
      '.dsh-stl-copy svg{display:block;pointer-events:none}',
      '.dsh-stl-status{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);white-space:nowrap}',
      '.dsh-stl-status[data-tone="failed"]{color:var(--dsw-alias-state-error-primary)}',
      '.dsh-stl-notice{position:fixed;z-index:200;top:16px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:8px;box-sizing:border-box;max-width:min(92vw,520px);padding:8px 12px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-toast-label);box-shadow:var(--dsw-elevation-prominent);font-size:13px;line-height:18px}',
      '.dsh-stl-notice-text{min-width:0;overflow-wrap:anywhere}',
      '.dsh-stl-notice-close{flex:none;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-toast-label);cursor:pointer;font-size:16px;line-height:1;padding:2px 5px}',
      '@media (hover: hover){.dsh-stl-notice-close:hover{background:var(--dsw-alias-interactive-bg-hover)}}',
      '.dsh-stl-notice-close:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}',
    ].join('');

    /** Build a URL object with session/title query parameters set. */
    function buildSessionUrl(href, sessionId, title) {
      const url = new URL(href, window.location.href);
      if (typeof sessionId === 'string' && sessionId !== '') {
        url.searchParams.set(SESSION_PARAM, sessionId);
        if (typeof title === 'string' && title !== '') url.searchParams.set(TITLE_PARAM, title);
        else url.searchParams.delete(TITLE_PARAM);
      } else {
        url.searchParams.delete(SESSION_PARAM);
        url.searchParams.delete(TITLE_PARAM);
      }
      return url;
    }

    /** Display title of one session-list summary. */
    function titleOf(summary) {
      if (!summary) return '';
      const title = typeof summary.title === 'string' && summary.title !== '' ? summary.title : summary.displayTitle;
      return typeof title === 'string' && title !== '' ? title : String(summary.id ?? '');
    }

    /** Whether a summary is retained by the main view. */
    function isMainView(summary) {
      return summary !== undefined && summary !== null
        && (summary.retainedBy ? (summary.retainedBy.mainView ?? 0) > 0 : false);
    }

    /** Find the session displayed by the main view, optionally preferring one id. */
    function currentSummary(snapshot, preferredId) {
      if (!snapshot || !snapshot.byId) return undefined;
      if (typeof preferredId === 'string' && isMainView(snapshot.byId[preferredId])) return snapshot.byId[preferredId];
      const ids = Array.isArray(snapshot.ids) ? snapshot.ids : [];
      for (const id of ids) {
        const summary = snapshot.byId[id];
        if (isMainView(summary)) return summary;
      }
      for (const id of Object.keys(snapshot.byId)) {
        const summary = snapshot.byId[id];
        if (isMainView(summary)) return summary;
      }
      return undefined;
    }

    /** Session id carried by the current URL, or undefined. */
    function requestedSessionId() {
      try {
        const value = new URLSearchParams(window.location.search).get(SESSION_PARAM);
        return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
      } catch {
        return undefined;
      }
    }

    /** Replace the URL path/query/hash without touching unrelated parameters. */
    function replaceUrl(sessionId, title) {
      const url = buildSessionUrl(window.location.href, sessionId, title);
      const next = `${url.pathname}${url.search}${url.hash}`;
      const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (next === current) return false;
      try {
        window.history.replaceState(window.history.state, '', next);
      } catch (error) {
        console.warn('dsh-session-title-link: failed to update the address bar', error);
        return false;
      }
      return true;
    }

    /** Write the displayed session into the address bar. */
    function writeDisplayedSession(snapshot, preferredId) {
      const summary = currentSummary(snapshot, preferredId);
      if (!summary) {
        replaceUrl(undefined, undefined);
        return;
      }
      replaceUrl(String(summary.id), titleOf(summary));
    }

    /** Tiny observable store for transient notices (app-level overlay slot). */
    function createNoticeStore() {
      let value = null;
      let seq = 0;
      const listeners = new Set();
      const publish = (next) => {
        value = next;
        for (const listener of [...listeners]) listener();
      };
      return {
        getSnapshot: () => value,
        subscribe(listener) {
          listeners.add(listener);
          return () => { listeners.delete(listener); };
        },
        show(message) {
          publish({ id: ++seq, message });
        },
        dismiss(id) {
          if (value === null || (id !== undefined && value.id !== id)) return;
          publish(null);
        },
      };
    }

    /**
     * Keep the URL in sync and open a deep-linked session once the catalog is
     * ready. `onFailure(sessionId, reason)` reports visible feedback; `reason`
     * is `'missing'` for timeout/not found and `'open'` when openSession throws.
     */
    function installUrlSync(ctx, onFailure) {
      const requested = requestedSessionId();
      let disposed = false;
      let initialHandled = requested === undefined;
      let pendingTarget = requested;
      let committing = false;
      let timer;
      let openTimer;
      const startedAt = Date.now();

      const listSnapshot = () => {
        try {
          return ctx.sessions.list.getSnapshot();
        } catch {
          return undefined;
        }
      };

      // Defer the ownership change out of the current list notification: the
      // workspace's initial restoration can call replaceMain() inside the same
      // synchronous retain() that published this list state, and an open
      // issued re-entrantly inside that callback would be released when the
      // outer replaceMain() finishes.
      const openTargetWhenSettled = (target) => {
        if (disposed || openTimer !== undefined) return;
        openTimer = window.setTimeout(() => {
          openTimer = undefined;
          if (disposed) return;
          initialHandled = true;
          pendingTarget = undefined;
          committing = true;
          let opened = false;
          try {
            if (ctx.layout && typeof ctx.layout.beginNavigation === 'function') ctx.layout.beginNavigation();
            ctx.uiWorkspace.openSession(target);
            opened = true;
          } catch (error) {
            console.warn(`dsh-session-title-link: failed to open session ${target}`, error);
          } finally {
            committing = false;
          }
          if (!opened) {
            if (typeof onFailure === 'function') onFailure(target, 'open');
            writeDisplayedSession(listSnapshot());
            return;
          }
          const after = listSnapshot();
          if (currentSummary(after, target)?.id === target) writeDisplayedSession(after, target);
          // Otherwise wait for the retention snapshot to mark the target; the
          // list subscription will write the URL then.
        }, 0);
      };

      const scheduleRetry = () => {
        if (timer !== undefined) return;
        if (Date.now() - startedAt >= DEEP_LINK_TIMEOUT_MS) {
          const target = pendingTarget;
          initialHandled = true;
          pendingTarget = undefined;
          console.warn(`dsh-session-title-link: session ${target} was not found; showing the current session`);
          if (typeof onFailure === 'function' && target !== undefined) onFailure(target, 'missing');
          writeDisplayedSession(listSnapshot());
          return;
        }
        timer = window.setTimeout(() => {
          timer = undefined;
          reconcile();
        }, DEEP_LINK_RETRY_MS);
      };

      const reconcile = () => {
        if (disposed || committing) return;
        const snapshot = listSnapshot();
        if (!initialHandled) {
          if (!snapshot || snapshot.phase !== 'ready') {
            // The session catalog is still loading; keep the requested URL intact.
            scheduleRetry();
            return;
          }
          const known = pendingTarget !== undefined && snapshot.byId !== undefined
            && Object.prototype.hasOwnProperty.call(snapshot.byId, pendingTarget);
          if (!known) {
            scheduleRetry();
            return;
          }
          openTargetWhenSettled(pendingTarget);
          return;
        }
        writeDisplayedSession(snapshot);
      };

      const unsubscribe = ctx.sessions.list.subscribe(reconcile);
      reconcile();
      return () => {
        disposed = true;
        unsubscribe();
        if (timer !== undefined) {
          window.clearTimeout(timer);
          timer = undefined;
        }
        if (openTimer !== undefined) {
          window.clearTimeout(openTimer);
          openTimer = undefined;
        }
      };
    }

    /** Fallback clipboard write for non-secure contexts. */
    function fallbackCopy(text) {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(textarea);
        return ok === true;
      } catch {
        return false;
      }
    }

    /** Copy text using the async clipboard API, falling back to execCommand. */
    function copyText(text) {
      if (typeof navigator !== 'undefined' && navigator.clipboard !== undefined
        && typeof navigator.clipboard.writeText === 'function' && window.isSecureContext === true) {
        return navigator.clipboard.writeText(text).then(
          () => true,
          () => fallbackCopy(text),
        );
      }
      return Promise.resolve(fallbackCopy(text));
    }

    /** Build the share URL for one session, always carrying session and title. */
    function shareUrlFor(sessionId, summary) {
      let title = titleOf(summary);
      if (title === '') {
        try {
          const current = new URL(window.location.href);
          if (current.searchParams.get(SESSION_PARAM) === String(sessionId)) {
            title = current.searchParams.get(TITLE_PARAM) ?? '';
          }
        } catch {
          // fall through to the id fallback
        }
      }
      if (title === '') title = String(sessionId);
      const url = buildSessionUrl(window.location.href, String(sessionId), title);
      return url.toString();
    }

    /** Inline copy / check / error icon for the header button. */
    function CopyIcon({ state }) {
      const svgProps = {
        viewBox: '0 0 24 24', width: 15, height: 15, fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round',
        strokeLinejoin: 'round', 'aria-hidden': true,
      };
      if (state === 'copied') {
        return React.createElement('svg', svgProps, React.createElement('path', { d: 'M5 12l5 5 9-9' }));
      }
      if (state === 'failed') {
        return React.createElement('svg', svgProps,
          React.createElement('path', { d: 'M12 7v6' }),
          React.createElement('path', { d: 'M12 17h.01' }));
      }
      return React.createElement('svg', svgProps,
        React.createElement('rect', { x: 9, y: 9, width: 11, height: 11, rx: 2 }),
        React.createElement('path', { d: 'M5 15V5a2 2 0 0 1 2-2h10' }));
    }

    /** Header action: copy the current session's shareable URL. */
    function CopySessionLinkButton(props) {
      const sessionId = props.sessionId;
      const t = props.t;
      const useSessions = props.useSessions;
      const summary = typeof useSessions === 'function'
        ? useSessions(state => (sessionId === undefined || !state?.byId ? undefined : state.byId[sessionId]))
        : undefined;
      const [state, setState] = React.useState('idle');
      const timer = React.useRef(undefined);
      React.useEffect(() => () => {
        if (timer.current !== undefined) {
          window.clearTimeout(timer.current);
          timer.current = undefined;
        }
      }, []);
      const flash = (next) => {
        setState(next);
        if (timer.current !== undefined) window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => {
          timer.current = undefined;
          setState('idle');
        }, next === 'failed' ? FAILED_FLASH_MS : COPIED_FLASH_MS);
      };
      const onClick = () => {
        if (sessionId === undefined || sessionId === null) return;
        const href = shareUrlFor(String(sessionId), summary);
        void copyText(href).then((ok) => {
          flash(ok ? 'copied' : 'failed');
        });
      };
      const label = state === 'copied' ? t('copied') : state === 'failed' ? t('copyFailed') : t('copyLink');
      return React.createElement('span', { className: 'dsh-stl-wrap' },
        React.createElement('button', {
          type: 'button',
          className: 'dsh-stl-copy',
          'data-state': state,
          title: label,
          'aria-label': label,
          onClick,
        }, React.createElement(CopyIcon, { state })),
        state === 'idle' ? null : React.createElement('span', {
          className: 'dsh-stl-status',
          'data-tone': state,
          role: 'status',
          'aria-live': 'polite',
        }, label));
    }

    /** Dismissible top notice for deep-link failures. */
    function LinkNotice(props) {
      const notice = props.useNotice(value => value);
      const t = props.t;
      const dismiss = props.dismiss;
      React.useEffect(() => {
        if (!notice) return undefined;
        const timer = window.setTimeout(() => dismiss(notice.id), NOTICE_HOLD_MS);
        return () => window.clearTimeout(timer);
      }, [notice, dismiss]);
      if (!notice) return null;
      return React.createElement('div', {
        className: 'dsh-stl-notice',
        role: 'status',
        'aria-live': 'polite',
      },
      React.createElement('span', { className: 'dsh-stl-notice-text' }, notice.message),
      React.createElement('button', {
        type: 'button',
        className: 'dsh-stl-notice-close',
        'aria-label': t('dismiss'),
        title: t('dismiss'),
        onClick: () => dismiss(notice.id),
      }, '×'));
    }

    function apply(ctx) {
      const noticeStore = createNoticeStore();
      const t = ctx.locale.bind(NS);

      ctx.effect(() => {
        if (typeof document === 'undefined' || document.head === null) return undefined;
        const old = document.querySelector(`style[data-plugin-css="${CSS_ID}"]`);
        if (old !== null && old !== undefined) old.remove();
        const tag = document.createElement('style');
        tag.dataset.plugin = NS;
        tag.dataset.pluginCss = CSS_ID;
        tag.textContent = CSS;
        document.head.appendChild(tag);
        return () => {
          if (tag.parentNode !== null && tag.parentNode !== undefined) tag.parentNode.removeChild(tag);
        };
      }, 'dsh-session-title-link: styles');

      ctx.effect(() => {
        const disposeZh = ctx.locale.register(NS, 'zh', ZH);
        const disposeEn = ctx.locale.register(NS, 'en', EN);
        return () => {
          disposeZh();
          disposeEn();
        };
      }, 'dsh-session-title-link: locale dictionaries');

      ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
        name: 'conversation.session.header.actions',
        id: 'dsh-session-title-link.copy',
        order: 480,
        locale: NS,
      }, CopySessionLinkButton));

      ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay',
        id: 'dsh-session-title-link.notice',
        order: 900,
        locale: NS,
        inject: () => ({
          hooks: { notice: noticeStore },
          dismiss: (id) => noticeStore.dismiss(id),
        }),
      }, LinkNotice));

      ctx.effect(() => installUrlSync(ctx, (id, reason) => {
        noticeStore.show(t(reason === 'open' ? 'sessionOpenFailed' : 'sessionNotFound', { id }));
      }), 'dsh-session-title-link: URL sync');
    }

    const api = {
      name: NS,
      inject: ['slots', 'sessions', 'uiWorkspace', 'locale', 'layout'],
      apply,
    };
    // Expose pure helpers for tests and diagnostics without affecting the slot kit.
    api.__test = {
      buildSessionUrl,
      titleOf,
      currentSummary,
      requestedSessionId,
      writeDisplayedSession,
      installUrlSync,
      shareUrlFor,
      createNoticeStore,
    };
    return api;
  },
});
