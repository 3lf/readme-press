export interface CollectionOptions {
  configFile: string;
  /** Select a new local directory. */
  out: string;
}

export interface CollectionFile {
  name: string;
  format: 'pdf' | 'epub' | 'extra';
  book?: string;
  quality?: 'normal' | 'high' | 'print';
  pages?: number;
  aliasOf?: string;
  bytes: number;
  sha256: string;
  /** Only a matching author confirmation sets this field. */
  confirmed?: true;
  versionUrl?: string;
  latestUrl?: string;
}

export interface CollectionReceipt {
  version: string | null;
  preview: boolean;
  repository: string;
  sourceCommit: string;
  sourceUrl: string;
  github: { files: number; links: number; warnings: number } | null;
  books: Array<{ id: string; title: string; edition: string; pages: number; codeFiles: number }>;
  files: CollectionFile[];
}

export declare function runCollection(options: CollectionOptions): Promise<CollectionReceipt>;
