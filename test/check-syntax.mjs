import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

for (const directory of ['bin', 'src', 'test']) {
  const root = join(import.meta.dirname, '..', directory);
  for (const file of readdirSync(root).filter((name) => name.endsWith('.mjs')).sort()) {
    execFileSync(process.execPath, ['--check', join(root, file)], { stdio: 'inherit' });
  }
}
