import type { Diagnostic, LoadedConfig, ReadmePressConfig } from './types.d.ts';

export type { DiagnosticsMode, NetworkPolicy, RawHtmlMode, ReadmePressConfig } from './types.d.ts';

/** Preserve config inference while authoring a trusted configuration. */
export declare function defineConfig<T extends ReadmePressConfig>(config: T): T;

// A caller can hide the source field without removing it from the object.
type ValidatedSource<T> = T extends { source: infer S extends string | readonly string[] }
  ? { source: S extends string ? string : string[] }
  : unknown;
type Structured = Extract<ReadmePressConfig, { structure: object }>;
type ValidatedConfig<T> = ValidatedSource<T> & (
  T extends Pick<Structured, 'structure'> ? Structured : ReadmePressConfig
);
/** Validate config types and report or reject unknown core keys. */
export declare function validateConfig<T>(
  value: T,
  options?: { strict?: boolean },
): { config: ValidatedConfig<T>; diagnostics: Diagnostic[] };
/** Execute, validate, normalize, and resolve a README Press config file. */
export declare function loadConfig(configFile?: string, cwd?: string): Promise<LoadedConfig>;
/** Return the installed README Press package root. */
export declare function packageRoot(): string;
