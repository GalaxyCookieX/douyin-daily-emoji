import { spawn } from 'node:child_process';
import dns from 'node:dns/promises';
import {
  AGENTAPI_BIN,
  ALERT_STATE_FILE,
  PROJECT_ROOT,
  STATE_FILE,
  createLogger,
  getConfig,
  getShanghaiDateString,
  getShanghaiTimestamp,
  readJsonSafe,
  writeJsonAtomic,
} from './config.mjs';
import { sendDailyEmoji } from './douyin-send.mjs';
import { sendFeishuAlert } from './feishu.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForNetworkReady(logger, maxWaitMs = 30000) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    try {
      await dns.lookup('www.douyin.com');
      return true;
    } catch {
      logger.warn('网络尚未就绪（可能刚从休眠唤醒），2 秒后重试...');
      await sleep(2000);
    }
  }
  return false;
}

async function triggerAiFallback({ err, today, runId, logger, timeoutMs }) {
  const { targetFriendName, chromeDebugPort } = getConfig();
  const prompt = [
    `抖音每日自动发送随机表情脚本在阶段「${err.stage || 'unknown'}」失败：${err.message}`,
    `请接管处理本次兜底（runId=${runId}）：`,
    `1. 通过 chrome-devtools（或连接 http://127.0.0.1:${chromeDebugPort}）打开 https://www.douyin.com/ ，绝对不要关闭 Chrome，也绝对不要尝试绕过任何验证码/滑块。`,
    `2. 检查是否已登录：如果未登录或出现验证码，立即执行命令 \`node ${PROJECT_ROOT}/src/notify-failure.mjs "需要手动登录或安全验证" "${runId}"\` 并结束任务。`,
    `3. 如果已登录，打开私信查找唯一好友「${targetFriendName}」，发送一个随机 Unicode Emoji（如 😄、🔥、✨、🥳 等），并校验聊天气泡中确实新增了该 Emoji 且无失败标识。`,
    `4. 发送并校验成功后，将以下 JSON 写入 ${STATE_FILE}：{"lastSuccessDate":"${today}","lastSentAt":"${getShanghaiTimestamp()}","lastEmoji":"<你实际发送的emoji>","friend":"${targetFriendName}","via":"ai-fallback"}。`,
    `5. 若无法发送或校验失败，执行 \`node ${PROJECT_ROOT}/src/notify-failure.mjs "<失败原因>" "${runId}"\`。`,
  ].join('\n');

  logger.warn(`触发 AI 兜底会话 (${AGENTAPI_BIN})...`);

  const spawnResult = await new Promise((resolve) => {
    const child = spawn(
      AGENTAPI_BIN,
      ['new-conversation', '--title=抖音每日表情自动兜底', '--', prompt],
      { cwd: PROJECT_ROOT, stdio: 'pipe' },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => {
      stdout += d.toString();
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString();
    });
    child.on('error', (spawnErr) => {
      resolve({ ok: false, message: spawnErr.message });
    });
    child.on('close', (code) => {
      if (code === 0) {
        resolve({ ok: true, stdout });
      } else {
        resolve({ ok: false, message: stderr || stdout || `exit code ${code}` });
      }
    });
  });

  if (!spawnResult.ok) {
    logger.error(`唤醒 agentapi 失败: ${spawnResult.message}`);
    return { resolved: false, reason: `脚本失败(${err.message})，且唤醒 AI 兜底失败(${spawnResult.message})` };
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = readJsonSafe(STATE_FILE, {});
    if (state.lastSuccessDate === today) {
      logger.info(`AI 兜底已成功完成发送（Emoji=${state.lastEmoji}）`);
      return { resolved: true };
    }
    const alertState = readJsonSafe(ALERT_STATE_FILE, {});
    if (alertState.lastAlertRunId === runId) {
      logger.error('AI 兜底已确认失败并发送了飞书告警');
      return { resolved: false, alreadyAlerted: true };
    }
    await sleep(3000);
  }

  return {
    resolved: false,
    reason: `脚本异常(${err.message})，AI 兜底在 ${Math.round(timeoutMs / 1000)} 秒内未完成确认`,
  };
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const force = args.has('--force');
  const noAiFallback = args.has('--no-ai-fallback');
  const logger = createLogger();
  const config = getConfig();
  const today = getShanghaiDateString();
  const runId = `${today}-${Date.now()}`;

  const existingState = readJsonSafe(STATE_FILE, {});
  if (!force && existingState.lastSuccessDate === today) {
    logger.info(
      `今日 (${today}) 已成功发送过表情 (${existingState.lastEmoji || 'unknown'})，跳过执行`,
    );
    return;
  }

  const networkReady = await waitForNetworkReady(logger, 30000);
  if (!networkReady) {
    const reason = '等待 30 秒后网络仍未就绪，无法访问抖音';
    logger.error(reason);
    try {
      await sendFeishuAlert({
        title: '【告警】抖音每日自动发表情失败',
        stage: 'network-check',
        reason,
        logPath: logger.logPath,
        runId,
      });
    } catch (alertErr) {
      logger.error(`飞书告警发送失败: ${alertErr.message}`);
    }
    process.exit(1);
  }

  const NON_RETRYABLE_CODES = new Set([
    'CONFIG_ERROR',
    'AUTH_OR_CAPTCHA_REQUIRED',
    'AMBIGUOUS_OR_MISSING_FRIEND',
  ]);
  const MAX_ATTEMPTS = 2;

  let result;
  let lastError;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      result = await sendDailyEmoji({ logger });
      break;
    } catch (err) {
      lastError = err;
      logger.error(
        `第 ${attempt} 次执行失败 [${err.code || 'ERROR'} / ${err.stage || 'unknown'}]: ${err.message}`,
      );
      if (attempt < MAX_ATTEMPTS && !NON_RETRYABLE_CODES.has(err.code)) {
        logger.warn(`首次执行遇到临时异常 (${err.message})，5 秒后自动重试第 2 次...`);
        await sleep(5000);
        continue;
      }
      break;
    }
  }

  if (result) {
    writeJsonAtomic(STATE_FILE, {
      lastSuccessDate: today,
      lastSentAt: getShanghaiTimestamp(),
      lastEmoji: result.emoji,
      friend: result.friend,
      via: 'script',
    });
    logger.info(
      `执行成功: 已向「${result.friend}」发送 ${result.emoji} 并完成气泡送达校验 (Chrome 已保持开启)`,
    );

    if (config.notifyOnSuccess) {
      await sendFeishuAlert({
        title: '【成功通知】抖音每日自动发表情已完成',
        stage: 'verified',
        reason: `已向「${result.friend}」发送 ${result.emoji} 并校验气泡送达`,
        logPath: logger.logPath,
      });
    }
    return;
  }

  const err = lastError;
  const canTryAiFallback =
    !noAiFallback &&
    config.enableAiFallback &&
    !NON_RETRYABLE_CODES.has(err.code);

  if (canTryAiFallback && !process.env.ANTIGRAVITY_LS_ADDRESS) {
    logger.warn(
      '当前进程未处于 Antigravity 托管环境 (缺少 ANTIGRAVITY_LS_ADDRESS)，跳过 agentapi 兜底并直接发送飞书告警',
    );
  } else if (canTryAiFallback) {
    const fallbackResult = await triggerAiFallback({
      err,
      today,
      runId,
      logger,
      timeoutMs: config.aiFallbackTimeoutMs,
    });
    if (fallbackResult.resolved) {
      return;
    }
    if (fallbackResult.alreadyAlerted) {
      process.exit(1);
    }
    try {
      await sendFeishuAlert({
        title: '【告警】抖音每日自动发表情失败',
        stage: err.stage || 'ai-fallback',
        reason: fallbackResult.reason || err.message,
        logPath: logger.logPath,
        runId,
      });
    } catch (alertErr) {
      logger.error(`飞书告警发送失败: ${alertErr.message}`);
    }
    process.exit(1);
  }

  try {
    await sendFeishuAlert({
      title: '【告警】抖音每日自动发表情失败',
      stage: err.stage || 'script',
      reason: err.message,
      logPath: logger.logPath,
      runId,
    });
  } catch (alertErr) {
    logger.error(`飞书告警发送失败: ${alertErr.message}`);
  }
  process.exit(1);
}

main();
