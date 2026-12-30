export interface AuthoringIssue {
  severity: 'error' | 'warning';
  code: string;
  file: string;
  line: number;
  message: string;
}

interface BookFile {
  file: string;
  bytes: number;
}

export interface SplitPlan {
  file: string;
  next: string;
  line: number;
  title?: string;
  firstBytes: number;
  remainingBytes: number;
  redirects: Array<{ from: string; to: string }>;
  rewrites: Array<{ file: string; line: number; href: string; to: string }>;
}

export interface GithubReport {
  ok: boolean;
  diagnostics: AuthoringIssue[];
  files: Array<BookFile & {
    limit: number | null;
    remaining: number | null;
    links: number;
    images: number;
    headings: number;
  }>;
  assetBytes: number;
  plans: SplitPlan[];
  staged?: { directory: string; files: BookFile[] };
}

export interface StudyLink {
  href: string;
  file: string;
  line: number;
  page?: number;
  printed?: string;
}

export interface StudyReport {
  ok: boolean;
  diagnostics: AuthoringIssue[];
  exercises: Array<{ question: StudyLink; answer: StudyLink; hint?: StudyLink }>;
  terms: Array<{
    term: string;
    aliases: string[];
    definition?: string;
    explanation: StudyLink;
    example: StudyLink;
  }>;
  markdown: string;
}

/** Audit GitHub Markdown. Only write a proposed split to a new directory. */
export declare function runGithub(options: { configFile: string } & (
  { split: string; out: string } | { split?: never; out?: never }
)): Promise<GithubReport>;
/** Check exercise links and generate a Markdown study index. */
export declare function runStudy(options: { configFile: string }): Promise<StudyReport>;
