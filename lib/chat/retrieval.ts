// lib/chat/retrieval.ts
//
// Free, embedding-less retrieval for repo chat. Used in the browser to pick
// which files to read for a question (it already has the graph and file list),
// and on the server to cut those files into the most relevant excerpts.

// ─── Symbols (built once per analysis) ────────────────────────────────────────

const JS_SYMBOL_RE =
  /^\s*export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm;
const JS_LOCAL_FN_RE = /^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm;
const PY_SYMBOL_RE = /^(?:async\s+)?(?:def|class)\s+([A-Za-z_]\w*)/gm;

const MAX_SYMBOLS_PER_FILE = 15;

/** Top-level names a file declares (exports for JS/TS, defs/classes for Python). */
export function extractSymbols(path: string, content: string): string[] {
  const names = new Set<string>();
  const res = path.endsWith(".py") ? [PY_SYMBOL_RE] : [JS_SYMBOL_RE, JS_LOCAL_FN_RE];
  for (const re of res) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null && names.size < MAX_SYMBOLS_PER_FILE) names.add(m[1]);
  }
  return [...names];
}

// ─── Query terms ──────────────────────────────────────────────────────────────

const STOPWORDS = new Set(
  ("the a an and or of to in on for with from by is are was were be been how what where why when which who " +
    "does do did can could should would this that these those it its into about explain show me tell find " +
    "file files code repo repository project work works working handled handle use used using there here " +
    "please list all any some get set make").split(" "),
);

/** Related words that commonly appear in file and function names. */
const SYNONYMS: Record<string, string[]> = {
  login: ["auth", "signin", "session"],
  logout: ["auth", "signout", "session"],
  signup: ["auth", "register"],
  auth: ["login", "session", "token", "oauth", "middleware"],
  authentication: ["auth", "login", "session"],
  authorization: ["auth", "permission", "role", "guard"],
  user: ["users", "profile", "account"],
  database: ["db", "schema", "model", "prisma", "supabase", "migration"],
  db: ["database", "schema", "model", "prisma", "supabase"],
  schema: ["model", "types", "db"],
  model: ["models", "schema"],
  api: ["route", "routes", "handler", "endpoint", "controller"],
  endpoint: ["route", "api", "handler"],
  payment: ["payments", "billing", "checkout", "stripe", "razorpay", "subscription"],
  billing: ["payment", "checkout", "subscription", "invoice"],
  test: ["tests", "spec"],
  tests: ["test", "spec"],
  config: ["settings", "env", "configuration"],
  settings: ["config", "env"],
  error: ["errors", "exception", "handler"],
  cache: ["caching", "redis"],
  email: ["mail", "mailer", "smtp"],
  upload: ["file", "storage", "s3"],
  style: ["css", "theme", "styles"],
  state: ["store", "redux", "context", "zustand"],
  routing: ["router", "routes", "route"],
  entry: ["main", "index", "app", "page"],
};

function splitIdentifier(word: string): string[] {
  return word
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2") // createTRPCRouter → create TRPC Router
    .replace(/[_\-./]+/g, " ")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Light stemmer applied to both question words and file tokens, so "limited"
 * matches "limit", "exported" matches "export", "routes" matches "route".
 */
export function stem(word: string): string {
  let t = word.toLowerCase();
  if (t.length > 4 && t.endsWith("ies")) t = t.slice(0, -3) + "y";
  else if (t.length > 5 && t.endsWith("ing")) t = t.slice(0, -3);
  else if (t.length > 4 && t.endsWith("ed")) t = t.slice(0, -2);
  else if (t.length > 3 && t.endsWith("es") && !t.endsWith("ss")) t = t.slice(0, -2);
  else if (t.length > 3 && t.endsWith("s") && !t.endsWith("ss")) t = t.slice(0, -1);
  if (t.length > 4 && t.endsWith("e")) t = t.slice(0, -1);
  return t;
}

function stems(text: string): string[] {
  return splitIdentifier(text).map(stem);
}

export interface QueryTerms {
  /** stemmed term → weight (1 for words in the question, lower for related words) */
  weights: Map<string, number>;
  /** identifiers typed verbatim, e.g. "verifySession" or "build_graph" */
  identifiers: string[];
  /** the question's words before stemming (for finding lines in excerpts) */
  words: string[];
}

export function queryTerms(question: string): QueryTerms {
  const weights = new Map<string, number>();
  const identifiers: string[] = [];
  const words: string[] = [];
  const add = (word: string, w: number) => {
    if (word.length < 3 || STOPWORDS.has(word)) return;
    const term = stem(word);
    if (term.length < 3) return;
    weights.set(term, Math.max(weights.get(term) ?? 0, w));
  };

  for (const raw of question.match(/[A-Za-z_$][\w$.\-/]*/g) ?? []) {
    if (/[a-z][A-Z]|_/.test(raw) && raw.length >= 4) identifiers.push(raw.replace(/[.\-/].*$/, ""));
    for (const part of splitIdentifier(raw)) {
      if (part.length >= 3 && !STOPWORDS.has(part)) words.push(part);
      add(part, 1);
      for (const related of SYNONYMS[part] ?? SYNONYMS[stem(part)] ?? []) add(related, 0.6);
    }
  }
  return { weights, identifiers, words };
}

/** 1 for an exact stem match, 0.5 when one is a prefix of the other ("collab" / "collaboration"). */
function matchStrength(term: string, tokens: Set<string>): number {
  if (tokens.has(term)) return 1;
  for (const tok of tokens) {
    if (term.length >= 4 && tok.length > term.length && tok.startsWith(term)) return 0.5;
    if (tok.length >= 5 && term.length > tok.length && term.startsWith(tok)) return 0.5;
  }
  return 0;
}

// ─── File ranking ─────────────────────────────────────────────────────────────

export interface RepoIndex {
  paths: string[];
  graph?: Record<string, string[]>;
  pageRank?: Record<string, number>;
  /** path → comma-separated symbol names */
  symbols?: Record<string, string>;
  entryPoints?: string[];
}

const TEST_PATH = /(^|\/)(__tests__|tests?|e2e)\/|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)test_[^/]+\.py$/;
const CODE_PATH = /\.(?:[cm]?[jt]sx?|py|vue|svelte|astro|mdx)$/;
/** Filenames that say nothing; their folder name carries the meaning (webhooks/razorpay/route.ts). */
const GENERIC_NAMES = new Set(["route", "page", "index", "layout", "main", "__init__", "mod", "handler", "server", "client", "view", "views"]);

interface FileTokens {
  path: string;
  name: Set<string>;
  dir: Set<string>;
  symbolTokens: Set<string>;
  symbols: string[];
}

function tokenize(index: RepoIndex): FileTokens[] {
  return index.paths
    .filter((p) => CODE_PATH.test(p))
    .map((path) => {
      const parts = path.split("/");
      const fileName = parts[parts.length - 1];
      const stemName = fileName.replace(/\.[^.]+$/, "").split(".")[0];
      const dirs = parts.slice(0, -1);
      // Generic file names borrow their parent folder's name.
      const baseName = fileName.replace(/\.[^.]+$/, ""); // the extension isn't a word
      const nameSource = GENERIC_NAMES.has(stemName.toLowerCase()) && dirs.length ? `${dirs[dirs.length - 1]} ${baseName}` : baseName;
      const symbols = (index.symbols?.[path] ?? "").split(",").filter(Boolean);
      return {
        path,
        name: new Set(stems(nameSource)),
        dir: new Set(dirs.flatMap(stems)),
        symbolTokens: new Set(symbols.flatMap(stems)),
        symbols,
      };
    });
}

export function rankFilesForQuestion(index: RepoIndex, question: string, limit = 6): string[] {
  const { weights, identifiers } = queryTerms(question);
  const wantsTests = weights.has("test") || weights.has("spec");
  const idLower = new Set(identifiers.map((i) => i.toLowerCase()));
  const files = tokenize(index);

  // Rare terms ("eraser") say more than common ones ("tool"): weight by IDF.
  const n = Math.max(1, files.length);
  const idf = new Map<string, number>();
  for (const term of weights.keys()) {
    let df = 0;
    for (const f of files) {
      if (matchStrength(term, f.name) || matchStrength(term, f.dir) || matchStrength(term, f.symbolTokens)) df++;
    }
    idf.set(term, 0.3 + Math.log((n + 1) / (df + 1)) / Math.log(n + 1));
  }

  const scores = new Map<string, number>();
  for (const f of files) {
    let score = 0;
    for (const [term, w] of weights) {
      const weight = w * (idf.get(term) ?? 1);
      const inName = matchStrength(term, f.name);
      score += inName ? 3 * weight * inName : 1.5 * weight * matchStrength(term, f.dir);
      score += 2 * weight * matchStrength(term, f.symbolTokens);
    }
    // A function whose name covers several question words is a strong hint
    // (generate_reset_password_email for "password reset emails").
    let bestSymbol = 0;
    for (const sym of f.symbols) {
      if (idLower.has(sym.toLowerCase())) score += 8;
      const toks = new Set(stems(sym));
      let covered = 0;
      for (const term of weights.keys()) if (weights.get(term)! >= 1 && toks.has(term)) covered++;
      bestSymbol = Math.max(bestSymbol, covered);
    }
    if (bestSymbol >= 2) score += 1.5 * (bestSymbol - 1);

    if (score > 0) {
      score += ((index.pageRank?.[f.path] ?? 0) / 100) * 0.5;
      if (!wantsTests && TEST_PATH.test(f.path)) score *= 0.3;
      if (f.path.endsWith(".mdx")) score *= 0.5; // docs content, rarely what a code question needs
      scores.set(f.path, score);
    }
  }

  // Files right next to the best matches in the import graph are often needed too.
  const best = [...scores.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
  if (index.graph) {
    const importers = new Map<string, string[]>();
    for (const [src, targets] of Object.entries(index.graph)) {
      for (const t of targets) importers.set(t, [...(importers.get(t) ?? []), src]);
    }
    for (const [file, s] of best) {
      for (const nb of [...(index.graph[file] ?? []), ...(importers.get(file) ?? [])]) {
        if (!wantsTests && TEST_PATH.test(nb)) continue;
        scores.set(nb, (scores.get(nb) ?? 0) + s * 0.2);
      }
    }
  }

  const ranked = [...scores.entries()]
    .filter(([, s]) => s >= 0.8)
    .sort((a, b) => b[1] - a[1])
    .map(([p]) => p);

  // General questions ("explain the architecture"): entry points and hubs.
  if (ranked.length < limit) {
    const fallback = [
      ...(index.entryPoints ?? []),
      ...Object.entries(index.pageRank ?? {})
        .sort((a, b) => b[1] - a[1])
        .map(([p]) => p),
    ];
    for (const p of fallback) {
      if (ranked.length >= limit) break;
      if (!ranked.includes(p) && CODE_PATH.test(p) && !TEST_PATH.test(p)) ranked.push(p);
    }
  }
  return ranked.slice(0, limit);
}

// ─── Excerpts ─────────────────────────────────────────────────────────────────

/**
 * Cuts a file down to `maxChars`: the whole file if it fits, otherwise a few
 * header lines (imports) plus the regions around the lines that best match the
 * question. Windows shrink to fit rather than being dropped. Lines are
 * numbered so the model can cite them.
 */
export function buildExcerpt(content: string, question: string, maxChars: number): string {
  const lines = content.split("\n");
  const cost = (i: number) => lines[i].length + 7; // "1234| " prefix + newline
  const numbered = (i: number) => `${String(i + 1).padStart(4)}| ${lines[i]}`;
  if (lines.reduce((n, _, i) => n + cost(i), 0) <= maxChars) return lines.map((_, i) => numbered(i)).join("\n");

  const { weights, identifiers, words } = queryTerms(question);
  // Stems ("export") also match longer words in the code ("exportToSvg").
  const needles = [...new Set([...weights.keys(), ...words, ...identifiers.map((i) => i.toLowerCase())])];
  const hits: Array<{ line: number; score: number }> = [];
  lines.forEach((line, i) => {
    const lower = line.toLowerCase();
    let score = 0;
    for (const n of needles) if (lower.includes(n)) score += weights.get(n) ?? 1;
    // Definitions are better anchors than mentions.
    if (score > 0 && /^\s*(export\s+)?(async\s+)?(def|class|function|const|let|interface|type)\b/.test(line)) score += 1;
    if (score > 0) hits.push({ line: i, score });
  });
  hits.sort((a, b) => b.score - a.score || a.line - b.line);

  const keep = new Set<number>();
  let used = 0;
  const tryAdd = (from: number, to: number): boolean => {
    let extra = 0;
    for (let i = Math.max(0, from); i <= Math.min(lines.length - 1, to); i++) if (!keep.has(i)) extra += cost(i);
    if (used + extra + 8 > maxChars) return false;
    for (let i = Math.max(0, from); i <= Math.min(lines.length - 1, to); i++) keep.add(i);
    used += extra + 8; // room for a "…" separator
    return true;
  };

  tryAdd(0, maxChars > 2_000 ? 9 : 3); // imports / header
  for (const hit of hits.slice(0, 40)) {
    for (const radius of [12, 6, 2, 0]) if (tryAdd(hit.line - radius, hit.line + radius)) break;
  }

  const out: string[] = [];
  let last = -1;
  for (const i of [...keep].sort((a, b) => a - b)) {
    if (last !== -1 && i > last + 1) out.push("    | …");
    out.push(numbered(i));
    last = i;
  }
  if (last < lines.length - 1) out.push("    | …");
  return out.join("\n");
}
