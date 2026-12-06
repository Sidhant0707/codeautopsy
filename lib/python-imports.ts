// lib/python-imports.ts
//
// Extracts and resolves Python imports to repo file paths, so Python projects
// get a real dependency graph. Handles absolute imports (src/ layouts and
// projects nested in sub-folders), relative imports, packages (__init__.py)
// and `from pkg import submodule`.

import { dirname, joinPath } from "@/lib/resolve-aliases";

export interface PythonImport {
  /** Number of leading dots (0 = absolute import). */
  level: number;
  /** Dotted module path after the dots, may be "" for `from . import x`. */
  module: string;
  /** Names after `import` in a `from` statement (empty for plain `import`). */
  names: string[];
}

const FROM_RE = /^[ \t]*from[ \t]+(\.*)([\w.]*)[ \t]+import[ \t]+(\([^)]*\)|[^\n#;]+)/gm;
const IMPORT_RE = /^[ \t]*import[ \t]+([\w. \t,]+?)[ \t]*(?:#.*)?$/gm;

function stripStringsAndComments(source: string): string {
  // Blank out triple-quoted strings so docstring examples aren't read as imports.
  return source.replace(/("""|''')[\s\S]*?\1/g, (m) => m.replace(/[^\n]/g, " "));
}

/**
 * Blanks out lines that don't run when the module is imported: bodies of
 * functions (imports there are lazy, often on purpose to break cycles) and
 * `if TYPE_CHECKING:` blocks (only read by type checkers).
 */
export function keepModuleLevelCode(text: string): string {
  const lines = text.split("\n");
  const stack: Array<{ indent: number; skip: boolean }> = [];
  let open = 0; // unclosed brackets: the statement continues on the next line
  let stmt: { indent: number; first: string; skip: boolean } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    if (open === 0) {
      // A new statement starts on this line.
      const indent = line.length - line.trimStart().length;
      while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
      stmt = { indent, first: trimmed, skip: stack.some((b) => b.skip) };
    }
    if (stmt?.skip) lines[i] = "";

    // Count brackets outside string literals and comments.
    const code = line.replace(/(["'])(?:\\.|(?!\1).)*\1/g, '""').replace(/#.*$/, "");
    for (const ch of code) {
      if (ch === "(" || ch === "[" || ch === "{") open++;
      else if ((ch === ")" || ch === "]" || ch === "}") && open > 0) open--;
    }

    // Statement finished: if it opens a block ("def f(...) -> X:"), remember it.
    if (open === 0 && stmt) {
      if (/:$/.test(code.trimEnd())) {
        const isDef = /^(async\s+)?def\s/.test(stmt.first);
        const isTypeChecking =
          /^if\s+(?:[\w.]+\.)?TYPE_CHECKING\b/.test(stmt.first) && !/^if\s+not\b/.test(stmt.first);
        stack.push({ indent: stmt.indent, skip: stmt.skip || isDef || isTypeChecking });
      }
      stmt = null;
    }
  }
  return lines.join("\n");
}

/**
 * Lists a Python file's imports. With `runtimeOnly`, only imports that run when
 * the module is first imported (used to find real import cycles).
 */
export function extractPythonImports(source: string, runtimeOnly = false): PythonImport[] {
  const stripped = stripStringsAndComments(source);
  const text = runtimeOnly ? keepModuleLevelCode(stripped) : stripped;
  const out: PythonImport[] = [];
  let m: RegExpExecArray | null;

  FROM_RE.lastIndex = 0;
  while ((m = FROM_RE.exec(text)) !== null) {
    const names = m[3]
      .replace(/[()\\]/g, " ")
      .split(",")
      .map((n) => n.trim().split(/\s+as\s+/)[0].trim())
      .filter((n) => n && n !== "*" && /^\w+$/.test(n));
    out.push({ level: m[1].length, module: m[2], names });
  }

  IMPORT_RE.lastIndex = 0;
  while ((m = IMPORT_RE.exec(text)) !== null) {
    for (const part of m[1].split(",")) {
      const mod = part.trim().split(/\s+as\s+/)[0].trim();
      if (/^[\w.]+$/.test(mod)) out.push({ level: 0, module: mod, names: [] });
    }
  }

  return out;
}

function moduleFile(root: string, dotted: string, files: Set<string>): string | null {
  const base = joinPath(root, dotted.split(".").join("/"));
  if (!base && !dotted) return null;
  if (files.has(`${base}.py`)) return `${base}.py`;
  if (files.has(`${base}/__init__.py`)) return `${base}/__init__.py`;
  return null;
}

/**
 * Folders that could be on sys.path for this file, nearest first: ancestor
 * folders that are not themselves packages (no __init__.py), plus "src".
 * Package folders are skipped because Python 3 never resolves `import json`
 * relative to the current package (that was Python 2's implicit relative import).
 */
function candidateRoots(fromFile: string, files: Set<string>): string[] {
  const roots: string[] = [];
  let dir = dirname(fromFile);
  while (true) {
    if (!files.has(joinPath(dir, "__init__.py"))) roots.push(dir);
    if (!dir) break;
    dir = dirname(dir);
  }
  if (!roots.includes("src")) roots.push("src");
  return roots;
}

/**
 * Resolves the imports of one Python file to repo paths. Third-party and
 * standard-library imports resolve to nothing and are dropped.
 */
export function resolvePythonImports(
  imports: PythonImport[],
  fromFile: string,
  files: Set<string>,
): string[] {
  const resolved = new Set<string>();

  for (const imp of imports) {
    let roots: string[];
    if (imp.level > 0) {
      let base = dirname(fromFile);
      for (let i = 1; i < imp.level; i++) base = dirname(base);
      roots = [base];
    } else {
      roots = candidateRoots(fromFile, files);
    }

    for (const root of roots) {
      let found = false;

      // `from pkg import submodule` imports a module file when one exists.
      for (const name of imp.names) {
        const dotted = imp.module ? `${imp.module}.${name}` : name;
        const sub = moduleFile(root, dotted, files);
        if (sub) {
          resolved.add(sub);
          found = true;
        }
      }

      if (imp.module) {
        const mod = moduleFile(root, imp.module, files);
        if (mod) {
          resolved.add(mod);
          found = true;
        }
      } else if (imp.level > 0 && !found) {
        const init = joinPath(root, "__init__.py");
        if (files.has(init)) {
          resolved.add(init);
          found = true;
        }
      }

      if (found) break;
    }
  }

  resolved.delete(fromFile);
  return [...resolved];
}
