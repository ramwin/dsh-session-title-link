// dsh-session-title-link — browser half (client bundle).
//
// Two jobs:
//   1. Keep the address bar in `?session=<id>&title=<title>` for the session
//      displayed in the main view, and open the session named by the `session`
//      query parameter when the page loads. Other query parameters (such as
//      `token`) and the fragment are preserved.
//   2. Add a "Copy session link" button to the conversation header that copies
//      the current absolute URL with both query parameters.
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

    const ZH = {
      copyLink: '复制会话链接',
      copied: '已复制链接',
      copyFailed: '复制失败，请手动复制地址栏',
    };
    const EN = {
      copyLink: 'Copy session link',
      copied: 'Link copied',
      copyFailed: 'Copy failed; copy the address bar instead',
    };

    const CSS_ID = 'dsh-session-title-link/client.css';
    const CSS = [
      '.dsh-stl-copy{display:grid;place-items:center;width:28px;height:28px;flex:none;border:none;border-radius:999px;background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;padding:0;line-height:1}',
      '.dsh-stl-copy:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
      '.dsh-stl-copy:focus-visible{outline:2px solid var(--dsw-alias-label-tertiary);outline-offset:-2px}',
      '.dsh-stl-copy[data-copied="true"]{color:var(--dsw-alias-state-success-primary)}',
      '.dsh-stl-copy svg{display:block;pointer-events:none}',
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

    /** Keep the URL in sync and open a deep-linked session once the catalog is ready. */
    function installUrlSync(ctx) {
      const requested = requestedSessionId();
      let disposed = false;
      let initialHandled = requested === undefined;
      let pendingTarget = requested;
      let committing = false;
      let timer;
      const startedAt = Date.now();

      const listSnapshot = () => {
        try {
          return ctx.sessions.list.getSnapshot();
        } catch {
          return undefined;
        }
      };

      const reconcile = () => {
        if (disposed || committing) return;
        const snapshot = listSnapshot();
        if (!initialHandled) {
          if (!snapshot || snapshot.phase !== 'ready') {
            // The session catalog is still loading; keep the requested URL intact.
            if (timer === undefined) {
              timer = window.setTimeout(() => {
                timer = undefined;
                reconcile();
              }, DEEP_LINK_RETRY_MS);
            }
            return;
          }
          const known = pendingTarget !== undefined && snapshot.byId !== undefined
            && Object.prototype.hasOwnProperty.call(snapshot.byId, pendingTarget);
          if (known) {
            const target = pendingTarget;
            initialHandled = true;
            pendingTarget = undefined;
            committing = true;
            try {
              if (ctx.layout && typeof ctx.layout.beginNavigation === 'function') ctx.layout.beginNavigation();
              ctx.uiWorkspace.openSession(target);
            } catch (error) {
              console.warn(`dsh-session-title-link: failed to open session ${target}`, error);
            } finally {
              committing = false;
            }
            writeDisplayedSession(listSnapshot(), target);
            return;
          }
          if (Date.now() - startedAt >= DEEP_LINK_TIMEOUT_MS) {
            console.warn(`dsh-session-title-link: session ${pendingTarget} was not found; keeping the current view`);
            initialHandled = true;
            pendingTarget = undefined;
            writeDisplayedSession(snapshot);
            return;
          }
          if (timer === undefined) {
            timer = window.setTimeout(() => {
              timer = undefined;
              reconcile();
            }, DEEP_LINK_RETRY_MS);
          }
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

    /** Constrain a summary's link URL for the current origin. */
    function shareUrlFor(sessionId, summary) {
      const title = titleOf(summary);
      const url = buildSessionUrl(window.location.href, sessionId, title);
      return url.toString();
    }

    /** Inline link / check icon for the header button. */
    function CopyIcon({ copied }) {
      if (copied) {
        return React.createElement('svg', {
          viewBox: '0 0 24 24', width: 14, height: 14, fill: 'none',
          stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round',
          strokeLinejoin: 'round', 'aria-hidden': true,
        }, React.createElement('path', { d: 'M5 12l5 5 9-9' }));
      }
      return React.createElement('svg', {
        viewBox: '0 0 24 24', width: 14, height: 14, fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round',
        strokeLinejoin: 'round', 'aria-hidden': true,
      },
      React.createElement('path', { d: 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71' }),
      React.createElement('path', { d: 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71' }));
    }

    /** Header action: copy the current session's shareable URL. */
    function CopySessionLinkButton(props) {
      const sessionId = props.sessionId;
      const t = props.t;
      const useSessions = props.useSessions;
      const summary = typeof useSessions === 'function'
        ? useSessions(state => (sessionId === undefined || !state?.byId ? undefined : state.byId[sessionId]))
        : undefined;
      const [copied, setCopied] = React.useState(false);
      const timer = React.useRef(undefined);
      React.useEffect(() => () => {
        if (timer.current !== undefined) {
          window.clearTimeout(timer.current);
          timer.current = undefined;
        }
      }, []);
      const onClick = () => {
        if (sessionId === undefined || sessionId === null) return;
        const href = shareUrlFor(String(sessionId), summary);
        void copyText(href).then((ok) => {
          if (!ok) return;
          setCopied(true);
          if (timer.current !== undefined) window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => {
            timer.current = undefined;
            setCopied(false);
          }, COPIED_FLASH_MS);
        });
      };
      const label = copied ? t('copied') : t('copyLink');
      return React.createElement('button', {
        type: 'button',
        className: 'dsh-stl-copy',
        'data-copied': copied ? 'true' : 'false',
        title: label,
        'aria-label': label,
        onClick,
      }, React.createElement(CopyIcon, { copied }));
    }

    function apply(ctx) {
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

      ctx.effect(() => installUrlSync(ctx), 'dsh-session-title-link: URL sync');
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
    };
    return api;
  },
});
