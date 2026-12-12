import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AGENTAPI_BIN,
  LOGS_DIR,
  PROJECT_ROOT,
  ensureRuntimeDirs,
  getConfig,
} from '../src/config.mjs';

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

if (process.platform !== 'darwin') {
  console.error('This installer only supports macOS (launchd).');
  process.exit(1);
}

ensureRuntimeDirs();

const { scheduleHour, scheduleMinute, launchdLabel } = getConfig();
const homeDir = os.homedir();
const nodeBin = process.execPath;
const entryScript = path.join(PROJECT_ROOT, 'src', 'run-daily.mjs');
const launchAgentsDir = path.join(homeDir, 'Library', 'LaunchAgents');
const plistPath = path.join(launchAgentsDir, `${launchdLabel}.plist`);
const outLog = path.join(LOGS_DIR, 'launchd.out.log');
const errLog = path.join(LOGS_DIR, 'launchd.err.log');

const pathEntries = Array.from(
  new Set([
    path.dirname(nodeBin),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
    path.dirname(AGENTAPI_BIN),
  ]),
).join(':');

const plistContent = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escapeXml(launchdLabel)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escapeXml(nodeBin)}</string>
    <string>${escapeXml(entryScript)}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${escapeXml(PROJECT_ROOT)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${escapeXml(pathEntries)}</string>
    <key>HOME</key>
    <string>${escapeXml(homeDir)}</string>
  </dict>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key>
    <integer>${scheduleHour}</integer>
    <key>Minute</key>
    <integer>${scheduleMinute}</integer>
  </dict>
  <key>StandardOutPath</key>
  <string>${escapeXml(outLog)}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(errLog)}</string>
</dict>
</plist>
`;

fs.mkdirSync(launchAgentsDir, { recursive: true });
fs.writeFileSync(plistPath, plistContent, 'utf8');

execFileSync('plutil', ['-lint', plistPath], { stdio: 'inherit' });

const uid = process.getuid();
try {
  execFileSync('launchctl', ['bootout', `gui/${uid}/${launchdLabel}`], {
    stdio: 'ignore',
  });
} catch {
  // Ignore if not previously loaded
}

execFileSync('launchctl', ['bootstrap', `gui/${uid}`, plistPath], {
  stdio: 'inherit',
});

console.log(
  `Installed and loaded ${launchdLabel} at ${plistPath} (daily ${String(scheduleHour).padStart(2, '0')}:${String(scheduleMinute).padStart(2, '0')})`,
);
