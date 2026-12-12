import { ensureBrowserConnected } from './browser.mjs';
import { createLogger } from './config.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const logger = createLogger();
const { browser, wasAlreadyRunning, disconnectKeepOpen } =
  await ensureBrowserConnected({ logger });

try {
  const pages = await browser.pages();
  let page = pages.find((p) => {
    const url = p.url();
    return (
      url.startsWith('https://www.douyin.com') &&
      !url.includes('/download/') &&
      !url.includes('/agreements/')
    );
  });

  if (!page) {
    page = await browser.newPage();
    await page.goto('https://www.douyin.com/', {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
  }

  await page.bringToFront();
  await sleep(3000);

  const status = await page.evaluate(() => {
    const isVisible = (el) => {
      if (!el) return false;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const buttons = Array.from(document.querySelectorAll('button, [role="button"]'));
    const hasLoginBtn = buttons.some(
      (el) => isVisible(el) && el.textContent?.trim() === '登录',
    );
    const hasLoginModal = document.body?.innerText?.includes('登录后免费畅享高清视频');
    return {
      url: window.location.href,
      title: document.title,
      loggedIn: !hasLoginBtn && !hasLoginModal,
    };
  });

  logger.info(
    `已打开抖音页面 (复用已有Chrome=${wasAlreadyRunning}): ${JSON.stringify(status)}`,
  );
} finally {
  await disconnectKeepOpen();
}
