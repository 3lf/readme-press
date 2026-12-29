import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadConfig, validateConfig } from '../src/config.mjs';
import { invokeHook } from '../src/hooks.mjs';

const book = {
  metadata: { title: 'Hooks', author: 'Author', edition: 'First' },
  repository: { url: 'https://example.org' },
  structure: {
    introHeading: 'Introduction', githubTocHeading: 'Contents',
    parts: [{ title: 'One', startHeading: 'First chapter' }],
  },
};

test('only functions from the trusted config can run as hooks', () => {
  let calls = 0;
  const beforeLayout = () => { calls += 1; };
  const { config } = validateConfig({ ...book, hooks: { beforeLayout } });
  assert.equal(config.hooks.beforeLayout, beforeLayout);
  assert.equal(calls, 0);
  for (const hooks of [{ beforeLayout: 'asset.mjs' }, { inputs: 'asset.css' }]) {
    assert.throws(() => validateConfig({ ...book, hooks }), /hooks/iu);
  }
  assert.throws(() => validateConfig({ ...book, hooks: { beforeLayot: beforeLayout } }),
    (error) => error.details.keys.includes('hooks.beforeLayot'));
  for (const renderTimeoutMs of [0, -1, 0.25, Infinity, 2 ** 31]) {
    assert.throws(() => validateConfig({ ...book, renderTimeoutMs }), /renderTimeoutMs/u);
  }
  const repository = { ...book.repository, qr: { dark: 'black', light: '#ffffff' } };
  assert.throws(() => validateConfig({ ...book, repository }), /qr\.dark/u);
});

test('hook errors identify the step and edition and retain the cause', async () => {
  const cause = new Error('bad chapter');
  await assert.rejects(invokeHook({ afterLayout: async () => { throw cause; } }, 'afterLayout', { quality: 'high' }),
    (error) => error.cause === cause && error.code === 'ERR_BUILD_HOOK'
      && error.details.name === 'afterLayout' && error.details.quality === 'high');
});

test('the project boundary applies to hook inputs and symlinks', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'press-hook-boundary-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'README.md'), '# Introduction');
  if (process.platform !== 'win32') symlinkSync(import.meta.filename, join(dir, 'outside.mjs'));
  const references = ['../outside.mjs', 'missing.mjs', '.'];
  if (process.platform !== 'win32') references.push('outside.mjs');
  for (const [i, path] of references.entries()) {
    const file = join(dir, `config-${i}.mjs`);
    writeFileSync(file, `export default ${JSON.stringify({ ...book, hooks: { inputs: [path] } })};`);
    await assert.rejects(loadConfig(file), /hook input/iu);
  }
});
