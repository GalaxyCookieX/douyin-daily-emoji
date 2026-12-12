import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getConfig } from '../src/config.mjs';

if (process.platform !== 'darwin') {
  console.error('This uninstaller only supports macOS (launchd).');
  process.exit(1);
}

const { launchdLabel } = getConfig();
const plistPath = path.join(
  os.homedir(),
  'Library',
  'LaunchAgents',
  `${launchdLabel}.plist`,
);
const uid = process.getuid();

try {
  execFileSync('launchctl', ['bootout', `gui/${uid}/${launchdLabel}`], {
    stdio: 'inherit',
  });
} catch {
  console.log(`LaunchAgent gui/${uid}/${launchdLabel} was not loaded.`);
}

if (fs.existsSync(plistPath)) {
  fs.unlinkSync(plistPath);
  console.log(`Removed ${plistPath}`);
} else {
  console.log(`Plist not found at ${plistPath}`);
}
