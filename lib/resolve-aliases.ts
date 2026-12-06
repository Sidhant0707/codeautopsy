// lib/resolve-aliases.ts
//
// Resolves TypeScript/JavaScript path aliases ("@/lib/x", "~/utils") the way
// tsc does: from compilerOptions.paths and baseUrl, following "extends", and
// using the nearest tsconfig.json / jsconfig.json for each file (monorepos).

/**
 * Parses JSON with comments and trailing commas (tsconfig's format).
 * Comment markers inside strings, such as "**\/*.ts", are left alone.
 */
export function parseJsonc(text: string): unknown {
  const withoutComments = text.replace(
    /"(?:\\.|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
    (match) => (match.startsWith('"') ? match : ""),
  );
  const withoutTrailingCommas = withoutComments.replace(
    /"(?:\\.|[^"\\])*"|,(\s*[}\]])/g,
    (match, closer: string | undefined) => (closer !== undefined ? closer : match),
  );
  return JSON.parse(withoutTrailingCommas.replace(/^\uFEFF/, ""));
}

/** Kept for existing callers: returns compilerOptions.paths or {}. */
export function extractAliasesFromTsConfig(tsconfigContent: string): Record<string, string[]> {
  try {
    const parsed = parseJsonc(tsconfigContent) as { compilerOptions?: { paths?: Record<string, string[]> } };
    return parsed?.compilerOptions?.paths ?? {};
  } catch {
    console.warn("Failed to parse tsconfig.json content for aliases");
    return {};
  }
}

/** Kept for existing callers: resolves against a single paths map at the repo root. */
export function resolveImportAlias(rawImportPath: string, aliases: Record<string, string[]>): string {
  if (rawImportPath.startsWith(".")) return rawImportPath;
  const [first] = resolveWithPaths(rawImportPath, aliases, "");
  return first ?? rawImportPath;
}

// ─── Path helpers ─────────────────────────────────────────────────────────────

export function dirname(path: string): string {
  const i = path.lastIndexOf("/");
  return i === -1 ? "" : path.slice(0, i);
}

/** Joins repo-relative segments and resolves "." / "..". Never escapes the repo root. */
export function joinPath(...parts: string[]): string {
  const out: string[] = [];
  for (const part of parts.join("/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

function resolveWithPaths(spec: string, paths: Record<string, string[]>, base: string): string[] {
  // tsc picks the pattern with the longest prefix before "*".
  const patterns = Object.keys(paths).sort((a, b) => b.split("*")[0].length - a.split("*")[0].length);
  for (const pattern of patterns) {
    const targets = paths[pattern] ?? [];
    const star = pattern.indexOf("*");
    if (star === -1) {
      if (spec === pattern) return targets.map((t) => joinPath(base, t));
      continue;
    }
    const prefix = pattern.slice(0, star);
    const suffix = pattern.slice(star + 1);
    if (spec.length >= prefix.length + suffix.length && spec.startsWith(prefix) && spec.endsWith(suffix)) {
      const matched = spec.slice(prefix.length, spec.length - suffix.length);
      return targets.map((t) => joinPath(base, t.replace("*", matched)));
    }
  }
  return [];
}

// ─── Multi-config resolver ────────────────────────────────────────────────────

interface RawConfig {
  path: string;
  dir: string;
  baseUrl?: string;
  paths?: Record<string, string[]>;
  extends?: string;
}

interface EffectiveConfig {
  dir: string;
  /** Directory that `paths` targets are relative to. */
  pathsBase: string;
  paths: Record<string, string[]>;
  /** Absolute (repo-relative) baseUrl directory, if any. */
  baseUrlDir?: string;
}

const CONFIG_FILE = /(^|\/)(tsconfig|jsconfig)(\.[\w-]+)?\.json$/;
const SCOPE_CONFIG = /(^|\/)(tsconfig|jsconfig)\.json$/;

export function isAliasConfigFile(path: string): boolean {
  return CONFIG_FILE.test(path);
}

function readConfig(file: { path: string; content: string }): RawConfig | null {
  try {
    const json = parseJsonc(file.content) as {
      extends?: unknown;
      compilerOptions?: { baseUrl?: unknown; paths?: unknown };
    };
    const opts = json?.compilerOptions ?? {};
    return {
      path: file.path,
      dir: dirname(file.path),
      baseUrl: typeof opts.baseUrl === "string" ? opts.baseUrl : undefined,
      paths:
        opts.paths && typeof opts.paths === "object"
          ? (opts.paths as Record<string, string[]>)
          : undefined,
      extends: typeof json?.extends === "string" ? json.extends : undefined,
    };
  } catch {
    console.warn(`[aliases] Could not parse ${file.path}`);
    return null;
  }
}

function effective(cfg: RawConfig, byPath: Map<string, RawConfig>, depth = 0): EffectiveConfig {
  let parent: EffectiveConfig | undefined;
  if (cfg.extends && cfg.extends.startsWith(".") && depth < 5) {
    let target = joinPath(cfg.dir, cfg.extends);
    if (!target.endsWith(".json")) target += ".json";
    const parentCfg = byPath.get(target);
    if (parentCfg) parent = effective(parentCfg, byPath, depth + 1);
  }

  const baseUrlDir = cfg.baseUrl !== undefined ? joinPath(cfg.dir, cfg.baseUrl) : parent?.baseUrlDir;
  if (cfg.paths) {
    return { dir: cfg.dir, paths: cfg.paths, pathsBase: baseUrlDir ?? cfg.dir, baseUrlDir };
  }
  return {
    dir: cfg.dir,
    paths: parent?.paths ?? {},
    pathsBase: parent?.pathsBase ?? cfg.dir,
    baseUrlDir,
  };
}

export type AliasResolver = (specifier: string, fromFile: string) => string[];

/**
 * Builds a resolver from every tsconfig/jsconfig in `files`.
 * The resolver returns candidate repo paths (without extension handling) for
 * a non-relative import, or [] if no alias applies.
 */
export function buildAliasResolver(files: Array<{ path: string; content: string }>): AliasResolver {
  const raw = files.filter((f) => isAliasConfigFile(f.path)).map(readConfig).filter((c): c is RawConfig => !!c);
  const byPath = new Map(raw.map((c) => [c.path, c]));
  const scoped = raw
    .filter((c) => SCOPE_CONFIG.test(c.path))
    .map((c) => effective(c, byPath))
    .sort((a, b) => b.dir.length - a.dir.length);

  const nearest = (file: string): EffectiveConfig | undefined =>
    scoped.find((c) => c.dir === "" || file === c.dir || file.startsWith(c.dir + "/"));

  return (spec, fromFile) => {
    const cfg = nearest(fromFile);
    if (cfg) {
      const viaPaths = resolveWithPaths(spec, cfg.paths, cfg.pathsBase);
      if (viaPaths.length) return viaPaths;
      if (cfg.baseUrlDir !== undefined && !spec.startsWith("@/") && !spec.startsWith("~/")) {
        return [joinPath(cfg.baseUrlDir, spec)];
      }
    }
    // Common conventions when no config maps the alias (or none was found).
    if (spec.startsWith("@/") || spec.startsWith("~/")) {
      const rest = spec.slice(2);
      const root = cfg?.dir ?? "";
      return [joinPath(root, rest), joinPath(root, "src", rest)];
    }
    return [];
  };
}
