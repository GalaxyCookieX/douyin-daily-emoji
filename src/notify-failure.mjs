import { sendFeishuAlert } from './feishu.mjs';

const [, , reason = 'AI 兜底未能完成抖音表情发送', runId = ''] = process.argv;

try {
  const result = await sendFeishuAlert({
    title: '【告警】抖音每日自动发表情失败（AI 兜底未成功）',
    stage: 'ai-fallback',
    reason,
    runId,
  });
  console.log('Feishu failure alert sent:', JSON.stringify(result));
} catch (err) {
  console.error('Failed to send Feishu alert:', err.message);
  process.exit(1);
}
