#!/usr/bin/env node
/** Local preview entry point. Never installs dependencies or opens accounts. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
if (Number(process.versions.node.split('.')[0]) < 22) {
  console.error('Node.js 22 or newer is required. See START-HERE.md.');
  process.exit(1);
}
if (!fs.existsSync(path.join(root, 'node_modules/tsx/dist/cli.mjs'))) {
  console.error('Dependencies are missing. From this folder run: npm ci\nThen launch again. See START-HERE.md.');
  process.exit(1);
}
if (!fs.existsSync(path.join(root, 'dist/index.html'))) {
  console.error('Built UI is missing. Run: npm run build');
  process.exit(1);
}
const args = process.argv.slice(2);
const full = args.includes('--full');
if (args.some((arg) => !['--full', '--acknowledge-risk'].includes(arg)) || (full && !args.includes('--acknowledge-risk'))) {
  console.error('Default: read-only preview. Full app requires: --full --acknowledge-risk\nRead START-HERE.md and the security audit first.');
  process.exit(1);
}
if (full) {
  console.warn('FULL APP: can read configured folders, upload files, use credentials, load plugins and execute tools.\nNot production-ready. Native Windows execution/security limitations remain.');
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], { cwd: root, env: process.env, stdio: 'inherit' });
  child.on('error', (err) => { console.error(err.message); process.exitCode = 1; });
  child.on('exit', (code) => { process.exitCode = code ?? 1; });
} else {
  const { register } = await import('tsx/esm/api');
  register();
  const { startPreview } = await import('../server/local-preview.ts');
  await startPreview();
}
