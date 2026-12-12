import { ensureBrowserConnected } from './browser.mjs';
import { getConfig } from './config.mjs';

const EMOJI_POOL = [
  '😄',
  '🔥',
  '✨',
  '🥳',
  '😎',
  '🌟',
  '🙌',
  '🎉',
  '😊',
  '🍀',
  '💪',
  '🫡',
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class AutomationError extends Error {
  constructor(message, { code = 'DOM_INTERACTION_ERROR', stage = 'unknown' } = {}) {
    super(message);
    this.name = 'AutomationError';
    this.code = code;
    this.stage = stage;
  }
}

function pickRandomEmoji() {
  const index = Math.floor(Math.random() * EMOJI_POOL.length);
  return EMOJI_POOL[index];
}

async function getDouyinPage(browser) {
  const pages = await browser.pages();
  const existing = pages.find((p) => {
    const url = p.url();
    return (
      url.startsWith('https://www.douyin.com') &&
      !url.includes('/download/') &&
      !url.includes('/agreements/')
    );
  });

  const page = existing || (await browser.newPage());
  await page.bringToFront();

  await page.goto('https://www.douyin.com/', {
    waitUntil: 'domcontentloaded',
    timeout: 30000,
  });

  await sleep(4000);
  return page;
}

/**
 * Inspect page for login state or CAPTCHA challenges.
 * Never clicks or attempts to solve/bypass CAPTCHAs.
 */
async function ensureAuthenticatedAndNoCaptcha(page) {
  const check = await page.evaluate(() => {
    const isVisible = (el) => {
      if (!el) return false;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
        return false;
      }
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const captchaSelectors = [
      '#captcha_container',
      '.captcha_verify_container',
      'iframe[src*="captcha"]',
      'iframe[src*="verify"]',
      '[id*="captcha"]',
    ];
    const hasCaptchaNode = captchaSelectors.some((sel) =>
      Array.from(document.querySelectorAll(sel)).some(isVisible),
    );
    const bodyText = document.body?.innerText || '';
    const hasCaptchaText =
      bodyText.includes('请完成下列验证') ||
      bodyText.includes('拖动滑块') ||
      bodyText.includes('安全验证');

    const headerLoginBtn = Array.from(
      document.querySelectorAll('header button, [role="banner"] button, button, [role="button"]'),
    ).some((el) => isVisible(el) && el.textContent?.trim() === '登录');

    const hasLoginModal =
      bodyText.includes('登录后免费畅享高清视频') ||
      (bodyText.includes('扫码登录') && bodyText.includes('验证码登录'));

    return {
      hasCaptcha: hasCaptchaNode || hasCaptchaText,
      needsLogin: headerLoginBtn || hasLoginModal,
    };
  });

  if (check.hasCaptcha) {
    throw new AutomationError(
      '检测到抖音安全验证/滑块弹窗，脚本已安全中止，请在 Chrome 中手动完成验证',
      { code: 'AUTH_OR_CAPTCHA_REQUIRED', stage: 'captcha-check' },
    );
  }
  if (check.needsLogin) {
    throw new AutomationError(
      '抖音当前处于未登录状态，请在持久化 Chrome 窗口中扫码登录一次',
      { code: 'AUTH_OR_CAPTCHA_REQUIRED', stage: 'auth-check' },
    );
  }
}

async function openPrivateMessageDialog(page, logger) {
  const isDialogOpen = async () =>
    page.evaluate(() => {
      const dialog = document.querySelector('[data-e2e="im-dialog"]');
      if (!dialog) return false;
      const style = window.getComputedStyle(dialog);
      const rect = dialog.getBoundingClientRect();
      return (
        style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        rect.width > 0 &&
        rect.height > 0
      );
    });

  if (await isDialogOpen()) {
    logger?.info('检测到私信弹窗已处于打开状态');
    return;
  }

  const triggerRect = await page.evaluate(() => {
    const isVisible = (el) => {
      if (!el) return false;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const primary = document.querySelector('[data-e2e="im-entry"]');
    if (isVisible(primary)) {
      const r = primary.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, label: 'im-entry' };
    }

    const candidates = Array.from(
      document.querySelectorAll('header *, [role="banner"] *, a, button, div, span'),
    ).filter((el) => {
      if (!isVisible(el)) return false;
      const rect = el.getBoundingClientRect();
      if (rect.top > 120 || rect.width > 160 || rect.height > 80) return false;
      const text = el.textContent?.trim();
      return text === '私信' || text === '消息';
    });

    candidates.sort((a, b) => a.querySelectorAll('*').length - b.querySelectorAll('*').length);
    const fallback = candidates[0];
    if (!fallback) return null;
    const r = fallback.getBoundingClientRect();
    return {
      x: r.left + r.width / 2,
      y: r.top + r.height / 2,
      label: fallback.textContent?.trim() || '消息',
    };
  });

  if (!triggerRect) {
    throw new AutomationError('未在抖音顶部栏找到私信入口 ([data-e2e="im-entry"])', {
      code: 'DOM_INTERACTION_ERROR',
      stage: 'open-im-panel',
    });
  }

  logger?.info(`点击顶部私信入口 (${triggerRect.label}) 打开私信弹窗`);
  await page.mouse.click(triggerRect.x, triggerRect.y);

  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const ready = await page.evaluate(() => {
      const dialog = document.querySelector('[data-e2e="im-dialog"]');
      if (!dialog) return false;
      const style = window.getComputedStyle(dialog);
      const rect = dialog.getBoundingClientRect();
      if (style.display === 'none' || style.visibility === 'hidden' || rect.width <= 0) {
        return false;
      }
      return dialog.querySelectorAll('[data-e2e="conversation-item"]').length > 0;
    });
    if (ready) {
      await sleep(800);
      return;
    }
    await sleep(300);
  }

  if (await isDialogOpen()) {
    await sleep(800);
    return;
  }

  throw new AutomationError('点击私信入口后未能打开私信弹窗 ([data-e2e="im-dialog"])', {
    code: 'DOM_INTERACTION_ERROR',
    stage: 'open-im-panel',
  });
}

async function findAndSelectFriend(page, friendName, logger) {
  const findConversationMatches = async (allowSearchResult = false) =>
    page.evaluate((target, includeSearchResult) => {
      const isVisible = (el) => {
        if (!el) return false;
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };

      const dialog = document.querySelector('[data-e2e="im-dialog"]');
      if (!dialog) return [];

      const items = Array.from(
        dialog.querySelectorAll('[data-e2e="conversation-item"]'),
      ).filter(isVisible);

      const matches = [];
      for (const item of items) {
        const hasExactLeaf = Array.from(item.querySelectorAll('div, span, p')).some(
          (el) =>
            isVisible(el) &&
            el.children.length === 0 &&
            (el.textContent || '').trim() === target,
        );
        if (hasExactLeaf) {
          const r = item.getBoundingClientRect();
          matches.push({
            x: r.left + r.width / 2,
            y: r.top + r.height / 2,
            title: target,
          });
        }
      }

      if (matches.length > 0 || !includeSearchResult) {
        return matches;
      }

      // When using IM search, results render contact cards with a "发消息" button instead of conversation-item
      const leafNodes = Array.from(dialog.querySelectorAll('div, span, p')).filter(
        (el) =>
          isVisible(el) &&
          el.children.length === 0 &&
          (el.textContent || '').trim() === target,
      );
      const seenY = new Set();
      for (const leaf of leafNodes) {
        const r = leaf.getBoundingClientRect();
        const yBucket = Math.round(r.top / 20);
        if (seenY.has(yBucket)) continue;
        seenY.add(yBucket);

        const row = leaf.parentElement?.parentElement || leaf.parentElement;
        const sendMsgBtn = row
          ? Array.from(row.querySelectorAll('button, [role="button"], span, div')).find(
              (el) => isVisible(el) && (el.textContent || '').trim() === '发消息',
            )
          : null;
        const clickTarget = sendMsgBtn || leaf;
        const cr = clickTarget.getBoundingClientRect();
        matches.push({
          x: cr.left + cr.width / 2,
          y: cr.top + cr.height / 2,
          title: target,
        });
      }
      return matches;
    }, friendName, allowSearchResult);

  let matches = await findConversationMatches(false);

  if (matches.length === 0) {
    const searchInputPos = await page.evaluate(() => {
      const isVisible = (el) => {
        if (!el) return false;
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      const dialog = document.querySelector('[data-e2e="im-dialog"]');
      if (!dialog) return null;
      const input = Array.from(dialog.querySelectorAll('input')).find((el) => {
        if (!isVisible(el)) return false;
        const ph = el.getAttribute('placeholder') || '';
        return ph.includes('搜索') || ph.includes('查找');
      });
      if (!input) return null;
      const r = input.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });

    if (searchInputPos) {
      logger?.info(`最近会话未直接匹配「${friendName}」，尝试使用私信搜索框查找`);
      await page.mouse.click(searchInputPos.x, searchInputPos.y);
      await page.keyboard.type(friendName, { delay: 40 });
      await sleep(2000);
      matches = await findConversationMatches(true);
    }
  }

  if (matches.length === 0) {
    throw new AutomationError(
      `未在私信列表或搜索结果中找到好友「${friendName}」`,
      { code: 'DOM_INTERACTION_ERROR', stage: 'find-friend' },
    );
  }

  if (matches.length > 1) {
    throw new AutomationError(
      `存在 ${matches.length} 个同名「${friendName}」私信会话，为避免误发已中止`,
      { code: 'AMBIGUOUS_OR_MISSING_FRIEND', stage: 'find-friend' },
    );
  }

  const chosen = matches[0];
  logger?.info(`已定位唯一好友「${friendName}」，点击进入聊天窗口`);
  await page.mouse.click(chosen.x, chosen.y);
  await sleep(1500);
}

async function readMessageSnapshot(page, emoji) {
  return page.evaluate((targetEmoji) => {
    const isVisible = (el) => {
      if (!el) return false;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const dialog = document.querySelector('[data-e2e="im-dialog"]');
    if (!dialog) {
      return { totalCount: 0, emojiCount: 0, lastOutgoingText: null, lastHasFailure: false };
    }
    const dialogRect = dialog.getBoundingClientRect();
    const midX = dialogRect.left + dialogRect.width * 0.45;

    const bubbles = Array.from(dialog.querySelectorAll('[data-e2e="msg-item-content"]')).filter(
      isVisible,
    );

    const outgoing = bubbles
      .map((el) => {
        const r = el.getBoundingClientRect();
        return {
          el,
          text: (el.textContent || '').trim(),
          top: r.top,
          left: r.left,
        };
      })
      .filter((b) => b.left >= midX)
      .sort((a, b) => a.top - b.top);

    const hasFailureMarker = (node) => {
      const container =
        node.closest('[class*="MessageBox"], [class*="message"], [class*="msg"], [role="listitem"]') ||
        node.parentElement?.parentElement ||
        node.parentElement;
      if (!container) return false;
      const failureSelectors = [
        '[class*="fail"]',
        '[class*="error"]',
        '[class*="retry"]',
        '[aria-label*="失败"]',
        '[aria-label*="重发"]',
        '[title*="失败"]',
        '[title*="重发"]',
      ];
      return failureSelectors.some((sel) =>
        Array.from(container.querySelectorAll(sel)).some(isVisible),
      );
    };

    const lastOutgoing = outgoing[outgoing.length - 1];
    return {
      totalCount: bubbles.length,
      emojiCount: outgoing.filter((b) => b.text === targetEmoji).length,
      lastOutgoingText: lastOutgoing ? lastOutgoing.text : null,
      lastOutgoingTop: lastOutgoing ? Math.round(lastOutgoing.top) : null,
      lastHasFailure: lastOutgoing ? hasFailureMarker(lastOutgoing.el) : false,
    };
  }, emoji);
}

async function sendEmojiAndVerify(page, emoji, logger) {
  const editorRect = await page.evaluate(() => {
    const isVisible = (el) => {
      if (!el) return false;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const dialog = document.querySelector('[data-e2e="im-dialog"]');
    if (!dialog) return null;

    const editor =
      dialog.querySelector('[data-e2e="msg-input"] [contenteditable="true"]') ||
      dialog.querySelector('[contenteditable="true"], textarea, [role="textbox"]');

    if (!isVisible(editor)) return null;
    const r = editor.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });

  if (!editorRect) {
    throw new AutomationError('进入会话后未找到私信输入框 ([data-e2e="msg-input"])', {
      code: 'DOM_INTERACTION_ERROR',
      stage: 'locate-composer',
    });
  }

  const before = await readMessageSnapshot(page, emoji);
  logger?.info(
    `发送前气泡状态: total=${before.totalCount}, emojiCount=${before.emojiCount}, last="${before.lastOutgoingText}"`,
  );

  await page.mouse.click(editorRect.x, editorRect.y);
  await sleep(250);
  await page.keyboard.type(emoji, { delay: 30 });
  await sleep(300);
  await page.keyboard.press('Enter');

  // Wait up to 10s for chat bubble to reflect newly sent message
  let matchedAfterSend = false;
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const current = await readMessageSnapshot(page, emoji);
    const countIncreased =
      current.totalCount > before.totalCount || current.emojiCount > before.emojiCount;
    const topShifted =
      current.lastOutgoingText === emoji &&
      current.lastOutgoingTop !== null &&
      current.lastOutgoingTop !== before.lastOutgoingTop;

    if (current.lastOutgoingText === emoji && (countIncreased || topShifted)) {
      matchedAfterSend = true;
      break;
    }
    await sleep(400);
  }

  if (!matchedAfterSend) {
    throw new AutomationError(
      `发送「${emoji}」后 10 秒内未检测到最新己方气泡更新为「${emoji}」，无法确认送达`,
      { code: 'DELIVERY_VERIFY_FAILED', stage: 'verify-bubble' },
    );
  }

  // Wait 2.5s to ensure no delayed send-failure / retry icon appears
  await sleep(2500);
  const settled = await readMessageSnapshot(page, emoji);
  if (settled.lastOutgoingText !== emoji || settled.lastHasFailure) {
    throw new AutomationError(
      `「${emoji}」气泡校验失败 (last="${settled.lastOutgoingText}", hasFailure=${settled.lastHasFailure})`,
      { code: 'DELIVERY_VERIFY_FAILED', stage: 'verify-bubble-settled' },
    );
  }

  logger?.info(
    `聊天气泡送达校验通过：最新己方气泡为「${settled.lastOutgoingText}」(total=${settled.totalCount}, emojiCount=${settled.emojiCount})`,
  );
}

/**
 * Connect to persistent Chrome, send a random emoji to TARGET_FRIEND_NAME on Douyin,
 * verify delivery in chat bubbles, and disconnect while keeping Chrome open.
 */
export async function sendDailyEmoji({ logger } = {}) {
  const { targetFriendName } = getConfig();
  if (!targetFriendName) {
    throw new AutomationError('请在 .env 中配置 TARGET_FRIEND_NAME（目标好友名称）', {
      code: 'CONFIG_ERROR',
      stage: 'config',
    });
  }
  const emoji = pickRandomEmoji();
  const { browser, wasAlreadyRunning, disconnectKeepOpen } =
    await ensureBrowserConnected({ logger });

  try {
    const page = await getDouyinPage(browser);
    await ensureAuthenticatedAndNoCaptcha(page);
    await openPrivateMessageDialog(page, logger);
    await findAndSelectFriend(page, targetFriendName, logger);
    await sendEmojiAndVerify(page, emoji, logger);

    return {
      emoji,
      friend: targetFriendName,
      wasAlreadyRunning,
    };
  } finally {
    await disconnectKeepOpen();
  }
}
