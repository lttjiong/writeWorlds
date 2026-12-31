// Builds WriteWorlds.app on this Mac and puts it in Applications.
import { packager } from '@electron/packager';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

if (process.platform !== 'darwin') { console.error('Run this on a Mac.'); process.exit(1); }
const [out] = await packager({
  dir: '.', out: 'out', overwrite: true, platform: 'darwin', arch: process.arch,
  appBundleId: 'com.ltt026.writeworlds', appCategoryType: 'public.app-category.productivity', prune: true, asar: false, icon: 'ui/icon.icns',
  ignore: [/^\/(out|test|scripts|\.github|\.git)($|\/)/],
});
const app = path.join(out, 'WriteWorlds.app');
// Apple chips only run signed apps. This signs it for this Mac alone.
execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
execFileSync('codesign', ['--verify', '--deep', app], { stdio: 'inherit' });

if (process.argv.includes('--build-only')) { console.log(`Built ${app}`); process.exit(0); }
let home = '/Applications';
try { fs.accessSync(home, fs.constants.W_OK); } catch { home = path.join(os.homedir(), 'Applications'); fs.mkdirSync(home, { recursive: true }); }
const dest = path.join(home, 'WriteWorlds.app');
fs.rmSync(dest, { recursive: true, force: true });
execFileSync('ditto', [app, dest]);
console.log(`Installed ${dest}`);
