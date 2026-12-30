import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ReadmePressError, toReadmePressError } from './errors.mjs';

const COMMON_OPTIONS = {
  debug: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
};

export function usage() {
  return `README Press

Usage:
  readme-press build --config readme-press.config.mjs --quality normal|high|print|all [--release-version v1.0.0]
  readme-press qa --config readme-press.config.mjs --quality normal|high|print|all [--release-version v1.0.0] [--render-all]
  readme-press diff --from <manifest> --to <manifest> --out <directory> [--quality normal|high|print]
  readme-press collection --config <collection.json> --out <new-folder>
  readme-press github --config <github.json> [--split path.md --out new-folder]
  readme-press study --config <study.json> [--markdown]
  readme-press epub --config <book.mjs> --out <book.epub> [--cover <image>] [--fonts] [--math mathml|image] [--manifest <manifest> [--quality normal|print|high]] [--commit SHA] [--release-version v1.0.0]
  readme-press proof --manifest <manifest> [--quality normal|high|print] [--checks all|text|layout] [--pdfium] [--out new-folder [--crops] [--compare <manifest>]]
  readme-press showcase --config <showcase.json> [--write]
  readme-press inspect [--manifest dist/manifest.json] [--quality normal|high|print] (--page N | --source path)
  readme-press locate --manifest <manifest> [--quality normal|high|print] [--page N | --printed-page N | --source path (--line N | --anchor id)] [--edition text] [--commit SHA] [--release-version tag]
  readme-press pipeline --config readme-press.config.mjs --release-version v1.0.0 [--commit SHA] [--render-all]
  readme-press release validate v1.0.0
  readme-press release prepare --config readme-press.config.mjs --version v1.0.0 [--commit SHA]
  readme-press release verify-render --manifest path --directory normal --directory high
  readme-press version | --version | -v`;
}

function usageError(message, cause) {
  return new ReadmePressError(message, {
    code: 'ERR_CLI_USAGE',
    cause,
    exitCode: 2,
  });
}

function parseOptions(args, options, { multiple = [], allowPositionals = false } = {}) {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      options: { ...options, ...COMMON_OPTIONS },
      strict: true,
      allowPositionals,
      tokens: true,
    });
  } catch (cause) {
    throw usageError(cause.message, cause);
  }
  const seen = new Set();
  for (const token of parsed.tokens) {
    if (token.kind !== 'option' || multiple.includes(token.name)) continue;
    if (seen.has(token.name)) throw usageError(`Option --${token.name} cannot be repeated.`);
    seen.add(token.name);
  }
  return parsed;
}

function requiredOption(values, name) {
  const value = values[name];
  if (value === undefined || value === '') throw usageError(`Missing required option --${name}.`);
  return value;
}

/** Parse and validate README Press CLI arguments without performing work. */
export function parseCliArgs(args) {
  if (!args.length || (args.length === 1 && ['help', '--help', '-h'].includes(args[0]))) {
    return { command: 'help', debug: false };
  }
  if (args.length === 1 && ['version', '--version', '-v'].includes(args[0])) {
    return { command: 'version', debug: false };
  }

  const [command, ...rest] = args;
  if (command === 'collection') {
    const { values } = parseOptions(rest, { config: { type: 'string' }, out: { type: 'string' } });
    if (values.help) return { command: 'help', debug: Boolean(values.debug) };
    return {
      command, configFile: requiredOption(values, 'config'), out: requiredOption(values, 'out'),
      debug: Boolean(values.debug),
    };
  }
  if (command === 'locate') {
    const { values } = parseOptions(rest, Object.fromEntries([
      'manifest', 'quality', 'page', 'printed-page', 'source', 'line', 'anchor', 'commit', 'edition', 'release-version',
    ].map((name) => [name, { type: 'string' }])));
    if (values.help) return { command: 'help', debug: Boolean(values.debug) };
    for (const key of Object.keys(values)) if (values[key] === '') throw usageError(`Missing value for --${key}.`);
    if (values.quality && !['normal', 'print', 'high'].includes(values.quality)) throw usageError('Select one quality.');
    if ([values.page, values['printed-page'], values.source].filter(Boolean).length > 1
      || [values.line, values.anchor].filter(Boolean).length !== Number(Boolean(values.source))) {
      throw usageError('Select one page or one source with a line or an anchor.');
    }
    for (const name of ['page', 'line']) {
      if (values[name] && (!/^[1-9]\d*$/u.test(values[name]) || !Number.isSafeInteger(Number(values[name])))) {
        throw usageError(`Use a positive integer for --${name}.`);
      }
    }
    return {
      command, manifestPath: resolve(requiredOption(values, 'manifest')), quality: values.quality,
      page: values.page && Number(values.page), printedPage: values['printed-page'],
      source: values.source, line: values.line && Number(values.line), anchor: values.anchor,
      sourceCommit: values.commit, edition: values.edition, releaseVersion: values['release-version'],
      debug: Boolean(values.debug),
    };
  }
  if (command === 'epub') {
    const { values } = parseOptions(rest, {
      config: { type: 'string' }, out: { type: 'string' }, cover: { type: 'string' }, fonts: { type: 'boolean' },
      manifest: { type: 'string' }, quality: { type: 'string' }, math: { type: 'string' },
      'release-version': { type: 'string' }, commit: { type: 'string' },
    });
    if (values.help) return { command: 'help', debug: Boolean(values.debug) };
    if (values.quality !== undefined && (!values.manifest || !['normal', 'print', 'high'].includes(values.quality))) {
      throw usageError('Select a manifest and a single PDF quality for EPUB page references.');
    }
    if (!['mathml', 'image'].includes(values.math ?? 'mathml')) throw usageError('Select mathml or image.');
    for (const key of Object.keys(values)) if (values[key] === '') throw usageError(`Missing value for --${key}.`);
    return {
      command, configFile: values.config, out: resolve(requiredOption(values, 'out')), cover: values.cover, fonts: Boolean(values.fonts),
      manifestPath: values.manifest && resolve(values.manifest), quality: values.quality,
      math: values.math ?? 'mathml', releaseVersion: values['release-version'],
      sourceCommit: values.commit, debug: Boolean(values.debug),
    };
  }
  if (command === 'proof') {
    const { values } = parseOptions(rest, {
      manifest: { type: 'string' }, quality: { type: 'string' }, checks: { type: 'string' },
      pdfium: { type: 'boolean' }, out: { type: 'string' }, crops: { type: 'boolean' }, compare: { type: 'string' },
    });
    if (values.help) return { command: 'help', debug: Boolean(values.debug) };
    if (values.quality !== undefined && !['normal', 'print', 'high'].includes(values.quality)) {
      throw usageError('Select one quality for proof checks.');
    }
    if (!['text', 'layout', 'all'].includes(values.checks ?? 'all')) throw usageError('Select text, layout or all.');
    if (values.pdfium && values.checks === 'layout') throw usageError('Select text or all for --pdfium.');
    if (values.crops || values.compare !== undefined) requiredOption(values, 'out');
    return {
      command, manifestPath: resolve(requiredOption(values, 'manifest')),
      quality: values.quality, checks: values.checks ?? 'all',
      out: values.out === undefined ? undefined : resolve(requiredOption(values, 'out')),
      compare: values.compare === undefined ? undefined : resolve(requiredOption(values, 'compare')),
      crops: Boolean(values.crops), pdfium: Boolean(values.pdfium), debug: Boolean(values.debug),
    };
  }
  if (command === 'diff') {
    const { values } = parseOptions(rest, {
      from: { type: 'string' }, to: { type: 'string' },
      out: { type: 'string' }, quality: { type: 'string' },
    });
    if (values.help) return { command: 'help', debug: Boolean(values.debug) };
    if (values.quality !== undefined && !['normal', 'print', 'high'].includes(values.quality)) {
      throw usageError('Select one quality for comparison.');
    }
    return {
      command,
      from: resolve(requiredOption(values, 'from')),
      to: resolve(requiredOption(values, 'to')),
      out: resolve(requiredOption(values, 'out')),
      quality: values.quality,
      debug: Boolean(values.debug),
    };
  }
  if (command === 'github' || command === 'study') {
    const { values } = parseOptions(rest, command === 'github'
      ? { config: { type: 'string' }, split: { type: 'string' }, out: { type: 'string' } }
      : { config: { type: 'string' }, markdown: { type: 'boolean' } });
    if (values.help) return { command: 'help', debug: Boolean(values.debug) };
    const options = { command, configFile: resolve(requiredOption(values, 'config')), debug: Boolean(values.debug) };
    if (command === 'study') return { ...options, markdown: Boolean(values.markdown) };
    if (values.split === undefined && values.out === undefined) return options;
    return { ...options, split: requiredOption(values, 'split'), out: resolve(requiredOption(values, 'out')) };
  }
  if (command === 'showcase') {
    const { values } = parseOptions(rest, { config: { type: 'string' }, write: { type: 'boolean' } });
    if (values.help) return { command: 'help', debug: Boolean(values.debug) };
    return {
      command, configFile: resolve(requiredOption(values, 'config')),
      write: Boolean(values.write), debug: Boolean(values.debug),
    };
  }
  if (command === 'inspect') {
    const { values } = parseOptions(rest, {
      manifest: { type: 'string' },
      quality: { type: 'string' },
      page: { type: 'string' },
      source: { type: 'string' },
    });
    if (values.help) return { command: 'help', debug: Boolean(values.debug) };
    if ((values.page === undefined) === (values.source === undefined) || values.source === '') {
      throw usageError('Use either --page or --source.');
    }
    if (values.page !== undefined && (!/^[1-9]\d*$/u.test(values.page) || !Number.isSafeInteger(Number(values.page)))) {
      throw usageError('Use a positive integer for --page.');
    }
    if (values.quality !== undefined && !['normal', 'print', 'high'].includes(values.quality)) {
      throw usageError('Select one quality for inspection.');
    }
    return {
      command,
      manifestPath: resolve(values.manifest ?? 'dist/manifest.json'),
      quality: values.quality,
      page: values.page === undefined ? undefined : Number(values.page),
      source: values.source,
      debug: Boolean(values.debug),
    };
  }
  if (command === 'build') {
    const { values } = parseOptions(rest, {
      config: { type: 'string' },
      quality: { type: 'string' },
      'release-version': { type: 'string' },
    });
    if (values.help) return { command: 'help', debug: Boolean(values.debug) };
    return {
      command,
      configFile: values.config,
      quality: values.quality ?? 'normal',
      releaseVersion: values['release-version'],
      debug: Boolean(values.debug),
    };
  }
  if (command === 'qa') {
    const { values } = parseOptions(rest, {
      config: { type: 'string' },
      quality: { type: 'string' },
      'release-version': { type: 'string' },
      'render-all': { type: 'boolean' },
    });
    if (values.help) return { command: 'help', debug: Boolean(values.debug) };
    return {
      command,
      configFile: values.config,
      quality: values.quality,
      releaseVersion: values['release-version'],
      renderAll: Boolean(values['render-all']),
      debug: Boolean(values.debug),
    };
  }
  if (command === 'pipeline') {
    const { values } = parseOptions(rest, {
      config: { type: 'string' },
      'release-version': { type: 'string' },
      commit: { type: 'string' },
      'render-all': { type: 'boolean' },
    });
    if (values.help) return { command: 'help', debug: Boolean(values.debug) };
    return {
      command,
      configFile: values.config,
      releaseVersion: requiredOption(values, 'release-version'),
      commit: values.commit,
      renderAll: Boolean(values['render-all']),
      debug: Boolean(values.debug),
    };
  }
  if (command === 'release') {
    const [subcommand, ...releaseArgs] = rest;
    if (subcommand === 'validate') {
      const { values, positionals } = parseOptions(releaseArgs, {}, { allowPositionals: true });
      if (values.help) return { command: 'help', debug: Boolean(values.debug) };
      if (positionals.length !== 1) throw usageError('release validate requires exactly one version.');
      return { command: 'release-validate', version: positionals[0], debug: Boolean(values.debug) };
    }
    if (subcommand === 'prepare') {
      const { values } = parseOptions(releaseArgs, {
        config: { type: 'string' },
        version: { type: 'string' },
        commit: { type: 'string' },
      });
      if (values.help) return { command: 'help', debug: Boolean(values.debug) };
      return {
        command: 'release-prepare',
        configFile: values.config,
        version: requiredOption(values, 'version'),
        commit: values.commit,
        debug: Boolean(values.debug),
      };
    }
    if (subcommand === 'verify-render') {
      const { values } = parseOptions(releaseArgs, {
        manifest: { type: 'string' },
        directory: { type: 'string', multiple: true },
      }, { multiple: ['directory'] });
      if (values.help) return { command: 'help', debug: Boolean(values.debug) };
      const directories = (values.directory ?? []).map((directory) => resolve(directory));
      if (!directories.length) throw usageError('At least one --directory is required.');
      return {
        command: 'release-verify-render',
        manifestPath: resolve(values.manifest ?? 'dist/manifest.json'),
        directories,
        debug: Boolean(values.debug),
      };
    }
    throw usageError(`Unknown release command: ${subcommand ?? '(missing)'}.`);
  }
  throw usageError(`Unknown command: ${command}.`);
}

/** Execute a parsed README Press CLI command. */
export async function runCli(args = process.argv.slice(2), output = console) {
  const parsed = parseCliArgs(args);
  if (parsed.command === 'collection') {
    const { runCollection } = await import('./collection.mjs');
    output.log(JSON.stringify(await runCollection(parsed), null, 2));
    return;
  }
  if (parsed.command === 'locate') {
    const { runLocate } = await import('./navigation.mjs');
    output.log(JSON.stringify(await runLocate(parsed), null, 2));
    return;
  }
  if (parsed.command === 'epub') {
    const { runEpub } = await import('./epub.mjs');
    output.log(JSON.stringify(await runEpub(parsed), null, 2));
    return;
  }
  if (parsed.command === 'proof') {
    const { runProof } = await import('./proof.mjs');
    const result = await runProof(parsed);
    output.log(JSON.stringify(result, null, 2));
    if (!result.ok) throw new ReadmePressError('Review the PDF proof report.', { code: 'ERR_PROOF' });
    return;
  }
  if (parsed.command === 'help') {
    output.log(usage());
    return;
  }
  if (parsed.command === 'version') {
    const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    output.log(packageJson.version);
    return;
  }
  if (parsed.command === 'diff') {
    const { runDiff } = await import('./diff.mjs');
    output.log(JSON.stringify(await runDiff(parsed), null, 2));
    return;
  }
  if (parsed.command === 'github' || parsed.command === 'study') {
    const result = parsed.command === 'github'
      ? await (await import('./github.mjs')).runGithub(parsed)
      : await (await import('./study.mjs')).runStudy(parsed);
    if (!(parsed.markdown && !result.ok)) output.log(parsed.markdown ? result.markdown : JSON.stringify(result, null, 2));
    if (!result.ok) {
      const issue = result.diagnostics.find((item) => item.severity === 'error');
      throw new ReadmePressError(`${issue.file}:${issue.line}: ${issue.message}`, { code: 'ERR_AUTHORING' });
    }
    return;
  }
  if (parsed.command === 'showcase') {
    const { runShowcase } = await import('./showcase.mjs');
    output.log(JSON.stringify(await runShowcase(parsed), null, 2));
    return;
  }
  if (parsed.command === 'inspect') {
    const { inspectSourceMap } = await import('./source-map.mjs');
    output.log(JSON.stringify(await inspectSourceMap(parsed), null, 2));
    return;
  }
  if (parsed.command === 'build') {
    const { runBuild } = await import('./build.mjs');
    await runBuild(parsed);
    return;
  }
  if (parsed.command === 'qa') {
    const { runQa } = await import('./qa.mjs');
    await runQa(parsed);
    return;
  }
  if (parsed.command === 'pipeline') {
    const [{ runBuild }, { loadConfig }, { runQa }, release] = await Promise.all([
      import('./build.mjs'),
      import('./config.mjs'),
      import('./qa.mjs'),
      import('./release.mjs'),
    ]);
    const releaseVersion = release.normalizeReleaseVersion(parsed.releaseVersion);
    await runBuild({ configFile: parsed.configFile, quality: 'all', releaseVersion });
    await runQa({
      configFile: parsed.configFile,
      quality: 'all',
      releaseVersion,
      renderAll: parsed.renderAll,
    });
    const config = await loadConfig(parsed.configFile);
    const result = release.prepareRelease({
      version: releaseVersion,
      manifestPath: resolve(config.outputDir, 'manifest.json'),
      outputDir: config.outputDir,
      commit: parsed.commit,
      release: config.release,
      config,
    });
    output.log(`Prepared ${result.version} release candidate with ${result.normal.pageCount} pages per edition.`);
    return;
  }
  if (parsed.command === 'release-validate') {
    const { normalizeReleaseVersion } = await import('./release.mjs');
    output.log(normalizeReleaseVersion(parsed.version));
    return;
  }
  if (parsed.command === 'release-prepare') {
    const [{ loadConfig }, { prepareRelease }] = await Promise.all([
      import('./config.mjs'),
      import('./release.mjs'),
    ]);
    const config = await loadConfig(parsed.configFile);
    const result = prepareRelease({
      version: parsed.version,
      manifestPath: resolve(config.outputDir, 'manifest.json'),
      outputDir: config.outputDir,
      commit: parsed.commit,
      release: config.release,
      config,
    });
    output.log(`Prepared ${result.version} release metadata for ${result.normal.pageCount} pages per edition.`);
    return;
  }
  if (parsed.command === 'release-verify-render') {
    const { verifyRenderedPages } = await import('./release.mjs');
    const pages = verifyRenderedPages(parsed);
    output.log(`Verified ${pages} rendered pages in each directory.`);
  }
}

export function reportCliError(error, args = process.argv.slice(2), output = console) {
  const normalized = toReadmePressError(error);
  output.error(args.includes('--debug') ? (normalized.stack ?? normalized.message) : normalized.message);
  return normalized.exitCode;
}
