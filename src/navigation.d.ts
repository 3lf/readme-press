type LocationQuery =
  | { page?: number; printedPage?: never; source?: never; line?: never; anchor?: never }
  | { printedPage: number | string; page?: never; source?: never; line?: never; anchor?: never }
  | { source: string; page?: never; printedPage?: never; line: number; anchor?: never }
  | { source: string; page?: never; printedPage?: never; anchor: string; line?: never };
export type LocateOptions = LocationQuery & {
  manifestPath: string;
  quality?: 'normal' | 'high' | 'print';
  sourceCommit?: string;
  releaseVersion?: string;
  edition?: string;
};
export interface PageLocation {
  page: number;
  printedPage: string | null;
  precision: 'cover' | 'generated' | 'continuation' | 'block' | 'range';
  file?: string;
  line?: number;
  endLine?: number;
  chapter?: string;
  section?: string;
  anchors?: string[];
  sourceUrl?: string;
  sectionUrl?: string;
}
export interface LocateResult {
  title: string;
  edition: string;
  sourceCommit: string | null;
  releaseVersion: string | null;
  quality: NonNullable<LocateOptions['quality']>;
  locations: PageLocation[];
}
/** Read a page or source location from one verified edition. Omit the query for the whole table. */
export declare function runLocate(options: LocateOptions): Promise<LocateResult>;
