/**
 * Verified compact runtime traces extracted verbatim from
 * `public/live-demo/recording.json` (version 1, repo: codeautopsy/todo-demo,
 * recordedAt: 2026-12-06T03:48:26Z).
 *
 * Keeping this typed fixture small avoids fetching the full recording.json
 * on the landing page. Provenance note: recording.json does not record which
 * sandbox provider executed the session; do not claim a specific provider.
 * Persistence uses a local JSON file (`server/data.json`), NOT SQL.
 */

export type LiveDemoTraceId = "empty" | "valid";
export type LiveDemoLayer = "client" | "validation" | "network" | "server" | "persistence";

export interface LiveDemoCodeLine {
  line: number;
  text: string;
  highlight?: boolean;
}

export interface LiveDemoStage {
  id: string;
  label: string;
  layer: LiveDemoLayer;
  status: "active" | "stopped" | "skipped" | "complete";
  title: string;
  summary: string;
  file: string | null;
  line: number | null;
  fn: string | null;
  detail: string;
  excerpt?: readonly LiveDemoCodeLine[];
}

export interface LiveDemoTrace {
  id: LiveDemoTraceId;
  recordingTraceId: string;
  toggleLabel: string;
  inputDisplay: string;
  outcomeBadge: string;
  outcomeKind: "stopped" | "persisted";
  outcomeSummary: string;
  httpSummary: string;
  serverSummary: string;
  /** Exact Add todo button rectangle in public/live-demo/app.png (640x500) */
  buttonRectPx: readonly [number, number, number, number];
  stages: readonly LiveDemoStage[];
}

export const LIVE_DEMO_META = {
  repo: "codeautopsy/todo-demo",
  recordedAt: "2026-12-06T03:48:26Z",
  sourceFile: "public/live-demo/recording.json",
  screenshot: "/live-demo/app.png",
  screenshotSize: [640, 500] as const,
} as const;

export const LIVE_DEMO_TRACES: Record<LiveDemoTraceId, LiveDemoTrace> = {
  empty: {
    id: "empty",
    recordingTraceId: "0dba5ef3070112f4bd19124d73bade3b",
    toggleLabel: "Empty submit",
    inputDisplay: '"" (empty)',
    outcomeBadge: "Stopped at validation · 0 requests",
    outcomeKind: "stopped",
    outcomeSummary: 'Returned "Write something first." inside the browser.',
    httpSummary: "None sent",
    serverSummary: "Not reached",
    buttonRectPx: [442, 98, 88, 39],
    stages: [
      {
        id: "empty-click",
        label: "UI Click",
        layer: "client",
        status: "active",
        title: "Submit clicked in TodoForm",
        summary: "Browser records the click on Add todo and calls handleSubmit.",
        file: "client/src/components/TodoForm.tsx",
        line: 6,
        fn: "handleSubmit",
        detail: "target: button[type=submit] ('Add todo') · line 20 → handler line 6",
        excerpt: [
          { line: 6, text: "async function handleSubmit(event: FormEvent) {", highlight: true },
          { line: 7, text: "  event.preventDefault();" },
          { line: 8, text: '  await onAdd(text); // text = ""', highlight: true },
          { line: 9, text: '  setText("");' },
          { line: 10, text: "}" },
        ],
      },
      {
        id: "empty-hook",
        label: "Hook",
        layer: "client",
        status: "active",
        title: "addTodo invokes validator",
        summary: 'useTodos receives text = "" and checks validateTitle before any API call.',
        file: "client/src/hooks/useTodos.ts",
        line: 15,
        fn: "addTodo",
        detail: 'args: { text: "" }',
        excerpt: [
          { line: 15, text: "const addTodo = useCallback(async (text: string) => {", highlight: true },
          { line: 16, text: "  const problem = validateTitle(text);", highlight: true },
          { line: 17, text: "  if (problem) {" },
          { line: 18, text: "    setError(problem);" },
          { line: 19, text: "    return;" },
          { line: 20, text: "  }" },
        ],
      },
      {
        id: "empty-stop",
        label: "Validation",
        layer: "validation",
        status: "stopped",
        title: "Rejected by validateTitle",
        summary: 'Returns "Write something first." and exits addTodo early.',
        file: "client/src/lib/validate.ts",
        line: 1,
        fn: "validateTitle",
        detail: 'return: "Write something first." → sets UI error state',
        excerpt: [
          { line: 1, text: "export function validateTitle(text: string): string | null {" },
          { line: 2, text: "  const title = text.trim();" },
          { line: 3, text: '  if (!title) return "Write something first.";', highlight: true },
          { line: 4, text: '  if (title.length > 80) return "Keep it under 80 characters.";' },
          { line: 5, text: "  return null;" },
          { line: 6, text: "}" },
        ],
      },
      {
        id: "empty-net",
        label: "Network",
        layer: "network",
        status: "skipped",
        title: "No request sent",
        summary: "createTodo and fetch('/api/todos') are never called on this path.",
        file: null,
        line: null,
        fn: null,
        detail: "0 outgoing HTTP calls in trace 0dba5ef3",
      },
      {
        id: "empty-server",
        label: "Server & JSON",
        layer: "persistence",
        status: "skipped",
        title: "Server never reached",
        summary: "No server handler runs and server/data.json is untouched.",
        file: null,
        line: null,
        fn: null,
        detail: "0 server events in trace 0dba5ef3",
      },
    ],
  },
  valid: {
    id: "valid",
    recordingTraceId: "e6a4b138a489705e4c568887acd291b3",
    toggleLabel: '"Buy milk" submit',
    inputDisplay: '"Buy milk"',
    outcomeBadge: "HTTP 201 · Persisted to data.json",
    outcomeKind: "persisted",
    outcomeSummary: "Passed validation, sent POST /api/todos, wrote JSON file, updated UI list.",
    httpSummary: "POST /api/todos → 201",
    serverSummary: "server/index.js → server/db.js",
    buttonRectPx: [442, 98, 88, 39],
    stages: [
      {
        id: "valid-click",
        label: "UI Click",
        layer: "client",
        status: "active",
        title: "Submit clicked with \"Buy milk\"",
        summary: "Same Add todo button triggers handleSubmit and passes text to addTodo.",
        file: "client/src/components/TodoForm.tsx",
        line: 6,
        fn: "handleSubmit",
        detail: 'args: text = "Buy milk" → TodoForm.tsx:6 → useTodos.ts:15',
        excerpt: [
          { line: 6, text: "async function handleSubmit(event: FormEvent) {", highlight: true },
          { line: 7, text: "  event.preventDefault();" },
          { line: 8, text: '  await onAdd(text); // text = "Buy milk"', highlight: true },
          { line: 9, text: '  setText("");' },
          { line: 10, text: "}" },
        ],
      },
      {
        id: "valid-check",
        label: "Validation",
        layer: "validation",
        status: "active",
        title: "validateTitle returns null",
        summary: "Trimmed title is non-empty and under 80 characters, so execution continues.",
        file: "client/src/lib/validate.ts",
        line: 1,
        fn: "validateTitle",
        detail: 'args: { text: "Buy milk" } → return: null',
        excerpt: [
          { line: 1, text: "export function validateTitle(text: string): string | null {" },
          { line: 2, text: "  const title = text.trim();" },
          { line: 3, text: '  if (!title) return "Write something first.";' },
          { line: 4, text: '  if (title.length > 80) return "Keep it under 80 characters.";' },
          { line: 5, text: "  return null; // passed", highlight: true },
          { line: 6, text: "}" },
        ],
      },
      {
        id: "valid-net",
        label: "HTTP Request",
        layer: "network",
        status: "active",
        title: "POST /api/todos dispatched",
        summary: "createTodo calls request('/todos', { method: 'POST', body: '{\"title\":\"Buy milk\"}' }).",
        file: "client/src/lib/api.ts",
        line: 21,
        fn: "createTodo",
        detail: 'POST /api/todos → status 201 Created',
        excerpt: [
          { line: 8, text: "async function request<T>(path: string, init?: RequestInit) {" },
          { line: 9, text: "  const res = await fetch(`/api${path}`, {", highlight: true },
          { line: 10, text: '    headers: { "content-type": "application/json" },' },
          { line: 21, text: "export function createTodo(title: string) {" },
          { line: 22, text: '  return request<Todo>("/todos", { method: "POST", body: JSON.stringify({ title }) });', highlight: true },
        ],
      },
      {
        id: "valid-server",
        label: "Server Route",
        layer: "server",
        status: "active",
        title: "Express route & domain logic",
        summary: "server/index.js routes to addTodo, which normalizes the title and creates a UUID.",
        file: "server/todos.js",
        line: 15,
        fn: "addTodo",
        detail: 'server/index.js:11 → server/todos.js:15 → normalizeTitle (line 4)',
        excerpt: [
          { line: 15, text: "function addTodo(input) {", highlight: true },
          { line: 16, text: "  const title = normalizeTitle(input);", highlight: true },
          { line: 17, text: "  const todo = { id: randomUUID(), title, done: false, createdAt: new Date().toISOString() };" },
          { line: 18, text: '  db.insert("todos", todo);', highlight: true },
          { line: 19, text: "  return todo;" },
        ],
      },
      {
        id: "valid-persist",
        label: "JSON Persist",
        layer: "persistence",
        status: "complete",
        title: "Written to server/data.json",
        summary: "db.insert appends the row and calls persist() using fs.writeFileSync. TodoList re-renders.",
        file: "server/db.js",
        line: 28,
        fn: "insert → persist",
        detail: "fs.writeFileSync(server/data.json) → 201 JSON → TodoList renders 'Buy milk'",
        excerpt: [
          { line: 16, text: "function persist() {" },
          { line: 17, text: "  fs.writeFileSync(FILE, JSON.stringify(tables, null, 2));", highlight: true },
          { line: 18, text: "}" },
          { line: 28, text: "function insert(table, row) {", highlight: true },
          { line: 29, text: "  tables[table] = [...all(table), row];" },
          { line: 30, text: "  persist();", highlight: true },
        ],
      },
    ],
  },
};
