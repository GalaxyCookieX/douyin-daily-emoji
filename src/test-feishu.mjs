import { sendFeishuAlert } from './feishu.mjs';

try {
  const result = await sendFeishuAlert({
    title: '【测试通知】抖音每日表情自动化',
    stage: 'webhook-connectivity-test',
    reason: '飞书机器人连通性与签名校验正常',
  });
  console.log('Feishu test succeeded:', JSON.stringify(result));
} catch (err) {
  console.error('Feishu test failed:', err.message);
  process.exit(1);
}
