export interface EpubOptions {
  configFile?: string;
  /** A new file with an .epub extension. */
  out: string;
  sourceCommit?: string;
  releaseVersion?: string;
  manifestPath?: string;
  quality?: 'normal' | 'print' | 'high';
  math?: 'mathml' | 'image';
  /** Local cover image relative to the config. */
  cover?: string;
  fonts?: boolean;
}

export interface EpubReceipt {
  format: 'epub';
  file: string;
  title: string;
  edition: string;
  repository: string;
  sourceCommit: string | null;
  releaseVersion: string | null;
  sourceSha256: string;
  sha256: string;
  bytes: number;
  chapters: number;
  links: number;
  assets: number;
  /** Number of confirmed page references, not a fixed EPUB page count. */
  pages: number;
  warnings: string[];
}

export declare function runEpub(options: EpubOptions): Promise<EpubReceipt>;
