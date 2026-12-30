import type { PageBox } from './types.d.ts';

export interface ProofOptions {
  manifestPath: string;
  quality?: 'high' | 'normal' | 'print';
  checks?: 'all' | 'text' | 'layout';
  /** Use the active Python environment for an independent PDFium extraction. */
  pdfium?: boolean;
  /** New, local report directory. Required with compare or crops. */
  out?: string;
  crops?: boolean;
  /** The original build manifest for a visual comparison. */
  compare?: string;
}
export interface ProofFinding {
  code: string;
  severity: 'error' | 'warning';
  detail: string;
  file: string;
  line: number;
  kind: string;
  page: number | null;
  box?: PageBox;
  expected?: string;
  actual?: { poppler: string; pdfium?: string } | { layout: string };
  suggestion?: string;
  crop?: string;
}
export interface ProofResult {
  ok: boolean;
  quality: NonNullable<ProofOptions['quality']>;
  pdfSha256: string;
  checks: NonNullable<ProofOptions['checks']>;
  summary: string;
  errors: number;
  warnings: number;
  findings: ProofFinding[];
  textRegions: number;
  layoutRegions: number;
  report?: string;
  comparison?: {
    report: string;
    summary: string;
    sameSource: boolean;
    sameLinks: boolean;
    reducedFonts: number;
  };
}
/** Inspect a local PDF from a build with proof enabled. No process exit or files by default. */
export declare function runProof(options: ProofOptions): Promise<ProofResult>;
