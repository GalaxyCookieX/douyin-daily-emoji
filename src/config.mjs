import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PROJECT_ROOT = path.resolve(__dirname, '..');
export const DATA_DIR = path.join(PROJECT_ROOT, 'data');
export const LOGS_DIR = path.join(PROJECT_ROOT, 'logs');
export const STATE_FILE = path.join(DATA_DIR, 'state.json');
export const ALERT_STATE_FILE = path.join(DATA_DIR, 'alert-state.json');

/**
 * Expand a leading "~/" in file paths to the current user's home directory.
 */
export function expandHome(targetPath) {
  if (!targetPath) return targetPath;
  if (targetPath === '~') return os.homedir();
  if (targetPath.startsWith('~/')) {
    return path.join(os.homedir(), targetPath.slice(2));
  }
  return targetPath;
}

/**
 * Parse a .env file into key-value pairs without overriding already-set process.env variables.
 */
function loadDotEnv(envPath) {
  if (!fs.existsSync(envPath)) {
    return;
  }
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

loadDotEnv(path.join(PROJECT_ROOT, '.env'));

export const AGENTAPI_BIN = expandHome(
  (
    process.env.AGENTAPI_BIN ||
    path.join(os.homedir(), '.gemini/antigravity/bin/agentapi')
  ).trim(),
);

export function ensureRuntimeDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(LOGS_DIR, { recursive: true });
}

export function getShanghaiDateString(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function getShanghaiTimestamp(date = new Date()) {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
    .format(date)
    .replace(/\//g, '-');
}

export function createLogger() {
  ensureRuntimeDirs();
  const dateStr = getShanghaiDateString();
  const logPath = path.join(LOGS_DIR, `run-${dateStr}.log`);

  const write = (level, message) => {
    const line = `[${getShanghaiTimestamp()}] [${level}] ${message}`;
    if (level === 'ERROR') {
      console.error(line);
    } else {
      console.log(line);
    }
    fs.appendFileSync(logPath, `${line}\n`, 'utf8');
  };

  return {
    logPath,
    info: (msg) => write('INFO', msg),
    warn: (msg) => write('WARN', msg),
    error: (msg) => write('ERROR', msg),
  };
}

export function readJsonSafe(filePath, fallback = {}) {
  try {
    if (!fs.existsSync(filePath)) {
      return fallback;
    }
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(filePath, data) {
  ensureRuntimeDirs();
  const tmpPath = `${filePath}.tmp-${process.pid}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function getConfig() {
  const debugPort = Number.parseInt(process.env.CHROME_DEBUG_PORT || '9333', 10);
  const aiFallbackTimeoutMs = Number.parseInt(
    process.env.AI_FALLBACK_TIMEOUT_MS || '180000',
    10,
  );
  const scheduleHour = Number.parseInt(process.env.SCHEDULE_HOUR || '9', 10);
  const scheduleMinute = Number.parseInt(process.env.SCHEDULE_MINUTE || '0', 10);
  return {
    feishuWebhookUrl: (process.env.FEISHU_WEBHOOK_URL || '').trim(),
    feishuSecret: (process.env.FEISHU_SECRET || '').trim(),
    targetFriendName: (process.env.TARGET_FRIEND_NAME || '').trim(),
    chromeExecutablePath: expandHome(
      (
        process.env.CHROME_EXECUTABLE_PATH ||
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
      ).trim(),
    ),
    chromeUserDataDir: expandHome(
      (
        process.env.CHROME_USER_DATA_DIR ||
        path.join(os.homedir(), '.cache/chrome-devtools-mcp/chrome-profile')
      ).trim(),
    ),
    chromeDebugPort: Number.isFinite(debugPort) ? debugPort : 9333,
    notifyOnSuccess: process.env.NOTIFY_ON_SUCCESS === 'true',
    enableAiFallback: process.env.ENABLE_AI_FALLBACK !== 'false',
    aiFallbackTimeoutMs: Number.isFinite(aiFallbackTimeoutMs)
      ? aiFallbackTimeoutMs
      : 180000,
    scheduleHour: Number.isFinite(scheduleHour) ? scheduleHour : 9,
    scheduleMinute: Number.isFinite(scheduleMinute) ? scheduleMinute : 0,
    launchdLabel: (process.env.LAUNCHD_LABEL || 'com.douyin.daily-emoji').trim(),
  };
}
