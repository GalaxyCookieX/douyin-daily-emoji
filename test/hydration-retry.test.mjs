import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ensureAuthenticatedAndNoCaptcha,
  openPrivateMessageDialog,
} from '../src/douyin-send.mjs';

function makeElement({
  textContent = '',
  children = [],
  rect = { left: 10, top: 10, width: 40, height: 30 },
  visible = true,
  queryMap = {},
} = {}) {
  return {
    textContent,
    children,
    getBoundingClientRect: () => rect,
    querySelectorAll: (sel) => queryMap[sel] || [],
    _visible: visible,
  };
}

function createMockPage(getState) {
  const clicks = [];
  return {
    clicks,
    mouse: {
      click: async (x, y) => {
        clicks.push({ x, y });
        getState().onClick?.(clicks.length, { x, y });
      },
    },
    evaluate: async (fn) => {
      const state = getState();
      const prevWindow = globalThis.window;
      const prevDocument = globalThis.document;
      globalThis.window = {
        getComputedStyle: (el) => ({
          display: el?._visible === false ? 'none' : 'block',
          visibility: el?._visible === false ? 'hidden' : 'visible',
          opacity: '1',
        }),
      };
      globalThis.document = {
        body: { innerText: state.bodyText || '' },
        querySelector: (sel) => state.selectors?.[sel] || null,
        querySelectorAll: (sel) => state.allSelectors?.[sel] || [],
      };
      try {
        return fn();
      } finally {
        globalThis.window = prevWindow;
        globalThis.document = prevDocument;
      }
    },
  };
}

test('ensureAuthenticatedAndNoCaptcha waits for delayed hydration and succeeds once im-entry appears', async () => {
  let evalCount = 0;
  const page = createMockPage(() => {
    evalCount += 1;
    const hydrated = evalCount >= 3;
    return {
      bodyText: '',
      selectors: {
        '[data-e2e="im-entry"]': hydrated ? makeElement({ textContent: '消息' }) : null,
        '[data-e2e="live-avatar"]': hydrated ? makeElement() : null,
      },
      allSelectors: {},
    };
  });

  await ensureAuthenticatedAndNoCaptcha(page, null, {
    timeoutMs: 500,
    pollMs: 20,
    loginConfirmMs: 100,
  });
  assert.equal(evalCount, 3);
});

test('ensureAuthenticatedAndNoCaptcha throws AUTH_OR_CAPTCHA_REQUIRED when login state persists', async () => {
  const loginBtn = makeElement({ textContent: '登录' });
  const page = createMockPage(() => ({
    bodyText: '登录后免费畅享高清视频',
    selectors: {},
    allSelectors: {
      'header button, [role="banner"] button, button, [role="button"]': [loginBtn],
    },
  }));

  await assert.rejects(
    () =>
      ensureAuthenticatedAndNoCaptcha(page, null, {
        timeoutMs: 300,
        pollMs: 20,
        loginConfirmMs: 60,
      }),
    (err) => err.code === 'AUTH_OR_CAPTCHA_REQUIRED' && err.stage === 'auth-check',
  );
});

test('openPrivateMessageDialog waits for im-entry hydration instead of clicking static 消息, and retries swallowed click', async () => {
  let evalCount = 0;
  let dialogOpened = false;
  const staticMsgEl = makeElement({
    textContent: '消息',
    rect: { left: 1060, top: 6, width: 32, height: 44 },
  });
  const imEntryEl = makeElement({
    textContent: '消息',
    rect: { left: 1062, top: 6, width: 32, height: 44 },
  });
  const convItemEl = makeElement({ textContent: '测试好友' });
  const imDialogEl = makeElement({
    rect: { left: 852, top: 56, width: 336, height: 754 },
    queryMap: { '[data-e2e="conversation-item"]': [convItemEl] },
  });

  const page = createMockPage(() => {
    evalCount += 1;
    const entryHydrated = evalCount >= 3;
    return {
      bodyText: '',
      selectors: {
        '[data-e2e="im-entry"]': entryHydrated ? imEntryEl : null,
        '[data-e2e="im-dialog"]': dialogOpened ? imDialogEl : null,
      },
      allSelectors: {
        'header *, [role="banner"] *, a, button, div, span': [staticMsgEl],
      },
      onClick: (clickNum) => {
        if (clickNum >= 2) {
          dialogOpened = true;
        }
      },
    };
  });

  const logs = [];
  const logger = {
    info: (m) => logs.push(m),
    warn: (m) => logs.push(m),
  };

  await openPrivateMessageDialog(page, logger, {
    entryWaitMs: 300,
    pollMs: 15,
    maxClicks: 3,
    dialogWaitPerClickMs: 60,
    retryDelayMs: 20,
  });

  assert.equal(page.clicks.length, 2);
  assert.ok(
    logs.every((m) => m.includes('(im-entry)') || m.includes('重试')),
    `Expected clicks to use im-entry, got logs: ${JSON.stringify(logs)}`,
  );
});
