import type {
  BuildManifest,
  BuildOptions,
  LoadedConfig,
  QaOptions,
  ReadmePressConfig,
  ReleaseResult,
  TransformReadmeConfig,
  TransformResult,
} from './types.d.ts';

export type * from './types.d.ts';
export * from './navigation.js';
export * from './collection.js';
export * from './epub.js';
export * from './proof.js';
export * from './authoring.js';
export { defineConfig, loadConfig, validateConfig } from './config.js';

export declare class ReadmePressError extends Error {
  readonly code: string;
  readonly details: unknown;
  readonly exitCode: number;
  constructor(message: string, options?: {
    code?: string;
    details?: unknown;
    cause?: unknown;
    exitCode?: number;
  });
}

/** Build and publish one or all PDF editions through manifest-last, per-file replacement. */
export declare function runBuild(options?: BuildOptions): Promise<BuildManifest>;
/** Verify the manifest, PDF containers, content, rendering, and project-specific gates. */
export declare function runQa(options?: QaOptions): Promise<{ failures: 0; manifest: BuildManifest }>;
type TocPath = string | (typeof globalThis extends { URL: { prototype: infer U } } ? U : never);
/** Read local chapter links from a Markdown list in their document order. */
export declare function sourcesFromToc(path: TocPath, options?: {
  configRoot?: TocPath;
  projectRoot?: TocPath;
}): string[];
/** Find source blocks and links for a PDF page or project-relative file. */
export declare function inspectSourceMap(options: {
  manifestPath: string;
  quality?: 'normal' | 'print' | 'high';
} & ({ page: number; source?: never } | { source: string; page?: never })): Promise<import('./types.d.ts').BookSourceMap>;
/** Compare the PDFs and source maps of two builds. */
export declare function runDiff(options: {
  from: string;
  to: string;
  out: string;
  quality?: 'normal' | 'print' | 'high';
}): Promise<{ report: string; summary: string; pages: Record<string, number[]> }>;
/** Prepare a GitHub README section. Only write files when write is true. */
export declare function runShowcase(options: {
  configFile: string;
  write?: boolean;
}): Promise<{ markdown: string; readme: string; assets: string[]; changed: boolean; written: boolean }>;
/** Validate and normalize a v-prefixed semantic release version. */
export declare function normalizeReleaseVersion(value: string): string;
/** Verify release artifacts and atomically write checksums and Markdown-safe notes. */
export declare function prepareRelease(options: {
  version: string;
  manifestPath: string;
  outputDir: string;
  commit?: string;
  release?: Record<string, unknown>;
}): ReleaseResult;
/** Confirm rendered page inventories against a build manifest. */
export declare function verifyRenderedPages(options: {
  manifestPath: string;
  directories: string[];
}): number;
export declare class GithubSlugger {
  /** Return a GitHub-compatible, document-unique heading slug. */
  slug(text: string): string;
  /** Reserve a unique name for a normalized fragment. */
  nextName(base: string): string;
}
/** Normalize a legacy anchor for loose matching. */
export declare function looseAnchor(value: string): string;
/** Select configured book chapters and parts from a Markdown syntax tree. */
export declare function selectBook(tree: unknown, structure: NonNullable<ReadmePressConfig['structure']>): {
  parts: Array<Record<string, unknown>>;
  chapters: Array<Record<string, unknown>>;
};
/** Transform Markdown into README Press's structured multi-edition document model. */
export declare function transformReadme(
  markdown: string,
  config: LoadedConfig | TransformReadmeConfig,
  context?: Record<string, unknown>,
): Promise<TransformResult>;
/** Escape text and isolate Latin, numeric, and mathematical runs for safe RTL HTML rendering. */
export declare function wrapLatinHtml(text: string): string;
