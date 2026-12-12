import crypto from 'node:crypto';
import {
  ALERT_STATE_FILE,
  getConfig,
  getShanghaiTimestamp,
  readJsonSafe,
  writeJsonAtomic,
} from './config.mjs';

/**
 * Compute Feishu Custom Bot v2 HMAC-SHA256 signature.
 */
function buildFeishuSignature(secret, timestamp) {
  const stringToSign = `${timestamp}\n${secret}`;
  return crypto.createHmac('sha256', stringToSign).update('').digest('base64');
}

/**
 * Send a text notification to the configured Feishu bot webhook.
 * When runId is supplied, records it to prevent duplicate alerts from main + AI fallback.
 */
export async function sendFeishuAlert({
  title,
  stage = 'unknown',
  reason,
  logPath = '',
  runId = '',
}) {
  const { feishuWebhookUrl, feishuSecret } = getConfig();
  if (!feishuWebhookUrl) {
    throw new Error('FEISHU_WEBHOOK_URL 未配置，无法发送飞书通知');
  }

  if (runId) {
    const alertState = readJsonSafe(ALERT_STATE_FILE, {});
    if (alertState.lastAlertRunId === runId) {
      return { skipped: true, reason: 'already_alerted_for_run' };
    }
  }

  const lines = [
    title,
    `时间：${getShanghaiTimestamp()}`,
    `阶段：${stage}`,
    `详情：${reason}`,
  ];
  if (logPath) {
    lines.push(`日志：${logPath}`);
  }

  const payload = {
    msg_type: 'text',
    content: {
      text: lines.join('\n'),
    },
  };

  if (feishuSecret) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    payload.timestamp = timestamp;
    payload.sign = buildFeishuSignature(feishuSecret, timestamp);
  }

  const res = await fetch(feishuWebhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const bodyText = await res.text();
  let data;
  try {
    data = JSON.parse(bodyText);
  } catch {
    throw new Error(`飞书接口返回非 JSON (${res.status}): ${bodyText}`);
  }

  if (!res.ok || data.code !== 0) {
    throw new Error(
      `飞书推送失败: HTTP ${res.status}, code=${data.code}, msg=${data.msg || bodyText}`,
    );
  }

  if (runId) {
    writeJsonAtomic(ALERT_STATE_FILE, {
      lastAlertRunId: runId,
      lastAlertAt: getShanghaiTimestamp(),
      stage,
      reason,
    });
  }

  return data;
}
