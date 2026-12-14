import { spawn } from 'node:child_process';
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';
import { getConfig } from './config.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function isDebugPortReady(port) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2000);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: controller.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Connect to an already-running Chrome on the shared debug port,
 * or launch Chrome detached with the persistent profile if not running.
 * Always keeps Chrome alive on disconnect.
 */
export async function ensureBrowserConnected({ logger } = {}) {
  const { chromeExecutablePath, chromeUserDataDir, chromeDebugPort } =
    getConfig();

  let wasAlreadyRunning = await isDebugPortReady(chromeDebugPort);

  if (!wasAlreadyRunning) {
    if (!fs.existsSync(chromeExecutablePath)) {
      throw new Error(`未找到 Chrome 可执行文件: ${chromeExecutablePath}`);
    }
    fs.mkdirSync(chromeUserDataDir, { recursive: true });

    logger?.info(
      `Chrome 未在端口 ${chromeDebugPort} 运行，正在启动持久化浏览器 (${chromeUserDataDir})...`,
    );

    const args = [
      `--user-data-dir=${chromeUserDataDir}`,
      `--remote-debugging-port=${chromeDebugPort}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--hide-crash-restore-bubble',
      '--disable-features=MacWebContentsOcclusion',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
    ];

    const child = spawn(chromeExecutablePath, args, {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();

    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      if (await isDebugPortReady(chromeDebugPort)) {
        break;
      }
      await sleep(400);
    }

    if (!(await isDebugPortReady(chromeDebugPort))) {
      throw new Error(
        `启动 Chrome 后未能在 15 秒内连接调试端口 ${chromeDebugPort}。若该 Profile 已被未开启 ${chromeDebugPort} 端口的旧 Chrome 占用，请先完全退出旧 Chrome 后重试。`,
      );
    }
  } else {
    logger?.info(`检测到端口 ${chromeDebugPort} 已有运行中的 Chrome，直接接入`);
  }

  const browser = await puppeteer.connect({
    browserURL: `http://127.0.0.1:${chromeDebugPort}`,
    defaultViewport: null,
  });

  const disconnectKeepOpen = async () => {
    try {
      if (browser.connected) {
        await browser.disconnect();
      }
    } catch {
      // Ignore disconnect errors while keeping Chrome open
    }
  };

  return {
    browser,
    wasAlreadyRunning,
    disconnectKeepOpen,
  };
}
