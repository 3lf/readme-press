export type OutputQuality = 'normal' | 'print' | 'high' | 'all';
export type RawHtmlMode = 'trusted' | 'safe' | 'deny';
export type DiagnosticsMode = 'warn' | 'strict';
type Edition = Exclude<OutputQuality, 'all'>;
type MaybePromise<T> = T | Promise<T>;

export interface HookContext {
  readonly quality: Edition;
  /** The temporary output folder for this build. */
  readonly outputDir: string;
  readonly releaseVersion: string | null;
}

/** Only the methods that hooks need. This type does not require the Node.js type package. */
export interface HookPage {
  evaluate<Args extends unknown[], Result>(fn: (...args: Args) => Result, ...args: Args): Promise<Awaited<Result>>;
  evaluateOnNewDocument<Args extends unknown[]>(fn: (...args: Args) => unknown, ...args: Args): Promise<unknown>;
  content(): Promise<string>;
}

export interface BuildHooks {
  /** Declare additional files that your callbacks read. */
  inputs?: string[];
  beforeLayout?(context: HookContext & { html: string; page: HookPage }): MaybePromise<string | void>;
  beforeViewer?(context: HookContext & { page: HookPage }): MaybePromise<void>;
  afterLayout?(context: HookContext & { page: HookPage }): MaybePromise<void>;
  bookmarkTitle?(context: HookContext & { title: string; slug: string }): MaybePromise<string>;
  beforePdfSave?(context: HookContext & { document: import('pdf-lib').PDFDocument }): MaybePromise<void>;
  afterBuild?(context: { outputDir: string; manifest: StagedManifest }): MaybePromise<void>;
}

export interface PageBox {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SourceBlock {
  recording?: string;
  noteLines?: number[];
  anchors?: string[];
  id: string;
  section: string;
  file: string;
  line: number;
  endLine: number;
  kind: string;
  sha256: string;
}

export interface BookSourceMap {
  version: 1;
  coverPages?: number;
  pageLabels?: string[];
  editionSha256?: string;
  repositoryPrefix?: string;
  sourceCommit: string | null;
  releaseVersion: string | null;
  pdfSha256: string;
  pageCount: number;
  blocks: Array<SourceBlock & { pages: number[]; boxes: PageBox[] }>;
  links: Array<PageBox & {
    /** Rectangles with the same anchor belong to one link in this map. */
    anchor?: number;
    target: string;
    destinationPage?: number;
    file?: string;
    line?: number;
    footer?: boolean;
    uri?: string;
  }>;
}

export interface NetworkPolicy {
  mode: 'trusted' | 'allowlist' | 'deny';
  allowHosts?: string[];
}

export interface Diagnostic {
  code: string;
  detail: string;
  severity?: 'warning' | 'error';
  /** Set to false for compatibility notices that must not break strict builds. */
  promoteInStrict?: boolean;
}

interface BookStructure {
  introHeading: string;
  githubTocHeading: string;
  parts: Array<{ title: string; startHeading: string }>;
}

/** Only a list of source files can omit the structure. */
type BookSource =
  | { source?: string | string[]; structure: BookStructure }
  | { source: string[]; structure?: BookStructure };

export type ReadmePressConfig = ConfigOptions & BookSource;

interface ConfigOptions {
  $schema?: string;
  sourceMap?: boolean;
  /** Include private text and geometry for local proof checks. Enables sourceMap. */
  proof?: boolean;
  /** Add localized PDF page labels and enable the source map. */
  pageLabels?: boolean;
  math?: boolean;
  examples?: {
    root: string;
    ref?: string;
    recordings?: string | string[];
    selectedRows?: string[];
    notes?: Record<string, Array<[line: string, title: string, explanation: string]>>;
  };
  hooks?: BuildHooks;
  renderTimeoutMs?: number;
  recompress?: boolean;
  outputDir?: string;
  projectRoot?: string;
  theme?: string | {
    name?: string;
    directory?: string;
    stylesheet?: string;
    cover?: string;
    mermaidConfig?: string;
    puppeteerConfig?: string;
  };
  metadata: {
    title: string;
    subtitle?: string;
    titlePrefix?: string;
    tagline?: string;
    author: string;
    edition: string;
    localDate?: string;
    latinDate?: string;
    language?: string;
    direction?: string;
    license?: string;
    subject?: string;
    creator?: string;
    numerals?: 'persian' | 'latin';
  };
  repository: {
    url: string;
    display?: string;
    branch?: string;
    qr?: { dark: string; light: string };
  };
  labels?: Record<string, string>;
  page?: { widthCm?: number; heightCm?: number; coverDpi?: number };
  toc?: { maxDepth?: number; chapterOnly?: string[] };
  outputs?: { normal?: string; print?: string; high?: string };
  footer?: false | {
    /** Make the footer text a link to repository.url. */
    link?: boolean;
    text?: string;
    size?: number;
    y?: number;
    opacity?: number;
    color?: [number, number, number];
  };
  cover?: {
    enabled?: boolean;
    file?: string;
    series?: string;
    titlePrefix?: string;
    title?: string;
    tagline?: string;
    repositoryNote?: string;
  };
  images?: {
    normalJpegQuality?: number;
    tallRatio?: number;
    classRules?: Array<{ endsWith: string; className: string }>;
  };
  mermaid?: {
    cacheDir?: string;
    config?: string;
    font?: string;
    fontFamily?: string;
    puppeteerConfig?: string;
  };
  contentRules?: {
    calloutClassRules?: Array<{ contains?: string; startsWith?: string; className: string }>;
    paragraphClassRules?: Array<{ contains?: string; startsWith?: string; className: string }>;
    chapterClassRules?: Array<{ titleStartsWith: string; className: string }>;
    tableClassRules?: Array<{ headerContains: string; className: string; label?: string }>;
    treeAriaLabel?: string;
  };
  security?: {
    rawHtml?: RawHtmlMode;
    network?: 'trusted' | 'allowlist' | 'deny' | NetworkPolicy;
    allowHosts?: string[];
    diagnostics?: DiagnosticsMode;
    strictConfig?: boolean;
  };
  qa?: Record<string, unknown>;
  release?: Record<string, unknown>;
}

export type LoadedConfig = LoadedOptions & BookSource;

interface LoadedOptions extends Omit<ConfigOptions, 'theme' | 'page' | 'footer' | 'cover' | 'mermaid'> {
  configFile: string;
  configRoot: string;
  projectRoot: string;
  contentRoot: string;
  repositoryRoot: string;
  packageRoot: string;
  sourcePath: string;
  sourcePaths: string[];
  sourceMap: boolean;
  hookInputs: string[];
  outputDir: string;
  themeRoot: string;
  theme: {
    name: string | null;
    directory: string;
    stylesheet: string;
    cover: string;
    mermaidConfig: string;
    puppeteerConfig: string;
  };
  page: { widthCm: number; heightCm: number; coverDpi: number };
  footer: null | {
    link?: boolean;
    text: string;
    size: number;
    y: number;
    opacity: number;
    color: [number, number, number];
  };
  cover: {
    enabled: boolean;
    file: string;
    series: string;
    titlePrefix: string;
    title: string;
    tagline: string;
    repositoryNote: string;
  };
  mermaid: {
    cacheDir: string;
    configPath: string;
    fontPath: string;
    fontFamily: string;
    mmdcPath: string | null;
    puppeteerConfig: string;
  };
  validationDiagnostics: Diagnostic[];
  outputs: { normal: string; print?: string; high: string };
  security: {
    rawHtml: RawHtmlMode;
    network: NetworkPolicy;
    diagnostics: DiagnosticsMode;
    strictConfig: boolean;
  };
  qa: Record<string, unknown> & { script?: string | null };
  release: Record<string, unknown>;
}

/** The normalized document-model fields accepted by the direct transform API. */
export interface TransformReadmeConfig {
  repository: ReadmePressConfig['repository'];
  structure: BookStructure;
  math?: boolean;
  examples?: ReadmePressConfig['examples'];
  configRoot?: string;
  toc?: ReadmePressConfig['toc'];
  images: Required<NonNullable<ReadmePressConfig['images']>>;
  contentRules: Omit<Required<NonNullable<ReadmePressConfig['contentRules']>>, 'tableClassRules'> & {
    tableClassRules?: NonNullable<ReadmePressConfig['contentRules']>['tableClassRules'];
  };
  mermaid: Partial<LoadedConfig['mermaid']>;
  contentRoot?: string;
  projectRoot?: string;
  security?: ReadmePressConfig['security'];
}

export interface BuildOutput {
  quality: Exclude<OutputQuality, 'all'>;
  imageMode: string;
  pdf: string;
  html: string;
  pageCount: number;
  bytes: number;
  sha256: string;
  linearized: boolean;
  externalRequests: string[];
  sourceMap?: { file: string; sha256: string };
  [key: string]: unknown;
}

export interface StagedManifest {
  engine: { name: string; version: string };
  source: string;
  /** Absolute input paths in book order for an array source. */
  sources?: string[];
  sourceSha256: string;
  sourceCommit: string | null;
  releaseVersion: string | null;
  requestedQuality: OutputQuality;
  primaryQuality: Exclude<OutputQuality, 'all'>;
  outputs: Partial<Record<Exclude<OutputQuality, 'all'>, BuildOutput>>;
  pageCount: number;
  diagnostics: Diagnostic[];
  publication?: {
    cleanup?: {
      reaped?: number;
      reapedPaths?: string[];
      reapedPathsTruncated?: boolean;
      removed?: number;
      removedPaths?: string[];
      removedPathsTruncated?: boolean;
    };
  };
  [key: string]: unknown;
}

export interface BuildManifest extends StagedManifest {
  generatedFiles: string[];
}

export interface BuildOptions {
  configFile?: string;
  quality?: OutputQuality;
  releaseVersion?: string;
}

export interface QaOptions extends BuildOptions {
  renderAll?: boolean;
}

export interface TransformResult {
  parts: Array<Record<string, unknown>>;
  chapters: Array<Record<string, unknown>>;
  headings: Array<Record<string, unknown>>;
  usedEmoji: Set<string>;
  diagrams: Map<string, string>;
  images: Map<string, Record<string, unknown>>;
  diagnostics: Diagnostic[];
  blocks?: SourceBlock[];
  contentInputs?: string[];
}

export interface ReleaseResult {
  version: string;
  outputs: Record<string, BuildOutput & { path: string }>;
  normal: BuildOutput & { path: string };
  print?: BuildOutput & { path: string };
  high: BuildOutput & { path: string };
  sourceCommit: string;
}
