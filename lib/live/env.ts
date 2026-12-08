// lib/live/env.ts
// Settings (environment variables) for a Live X-ray run: what the code reads,
// what the running app asked for without getting a value, pasting a .env file,
// and keeping the values someone typed out of everything that's recorded.

import type { LiveEnvRead, LiveEnvStatus, LiveEnvVar } from "./types";

/** Matches the names the sandbox accepts (see BLOCKED_ENV in live-runner/src/runner.mjs). */
export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const BLOCKED =
  /^(CA_\w*|NODE_OPTIONS|NODE_ENV|PATH|LD_\w*|DYLD_\w*|HOME|PWD|SHELL|USER|HOSTNAME|PORT|HOST|BROWSER|npm_\w*)$/;
const PUBLIC =
  /^(NEXT_PUBLIC_|VITE_|REACT_APP_|PUBLIC_|EXPO_PUBLIC_|NUXT_PUBLIC_|GATSBY_)/;

export function isSettable(name: string): boolean {
  return ENV_NAME.test(name) && !BLOCKED.test(name);
}

export function isPublicName(name: string): boolean {
  return PUBLIC.test(name);
}

/**
 * Reads KEY=value lines from a pasted .env file. Handles `export`, comments,
 * single and double quotes (double quotes may span lines and use \n escapes).
 */
export function parseDotenv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*[=:]\s?(.*)$/.exec(
      lines[i],
    );
    if (!m) continue;
    const name = m[1];
    let value = m[2].trim();
    const quote = value[0];
    if (quote === '"' || quote === "'" || quote === "`") {
      let body = value.slice(1);
      const closing = () =>
        quote === '"' ? body.search(/(?<!\\)"/) : body.indexOf(quote);
      // A double-quoted value can run over several lines (private keys).
      while (closing() === -1 && quote === '"' && i + 1 < lines.length) {
        i++;
        body += "\n" + lines[i];
      }
      const end = closing();
      value = end >= 0 ? body.slice(0, end) : body;
      if (quote === '"')
        value = value.replace(/\\n/g, "\n").replace(/\\"/g, '"');
    } else {
      value = value.replace(/\s+#.*$/, "");
    }
    out[name] = value;
  }
  return out;
}

const MASK = "••••••";

/**
 * Replaces each value (and any run of 24+ characters from its start, since
 * traced strings are cut short) inside the JSON form of `items` with a mask.
 * Same rule as the sandbox, which already does this for server events and logs.
 */
export function redactValues<T>(items: T[], values: string[]): T[] {
  const secrets = values
    .filter((v) => v.length >= 6)
    .map((v) => JSON.stringify(v).slice(1, -1));
  if (!secrets.length || !items.length) return items;
  let json = JSON.stringify(items);
  let changed = false;
  for (const v of secrets) {
    const head = v.slice(0, Math.min(v.length, 24));
    let from = 0;
    for (;;) {
      const i = json.indexOf(head, from);
      if (i === -1) break;
      let end = i + head.length;
      while (
        end < json.length &&
        end - i < v.length &&
        json[end] === v[end - i]
      )
        end++;
      json = json.slice(0, i) + MASK + json.slice(end);
      from = i + MASK.length;
      changed = true;
    }
  }
  return changed ? (JSON.parse(json) as T[]) : items;
}

export interface EnvRow extends LiveEnvVar {
  /** Where the running app read it without a value, if it did. */
  read?: LiveEnvRead;
}

export interface EnvGroups {
  /** Read by the running app with no value: the reason it broke, most likely. */
  needed: EnvRow[];
  /** Read by the code but not (yet) by the running app, with no real value here. */
  other: EnvRow[];
  /** Has a value: from the repo's .env file or given by the person. */
  set: EnvRow[];
}

/** Sorts the settings into the three lists the settings panel shows. */
export function groupEnv(
  status: LiveEnvStatus | undefined,
  reads: LiveEnvRead[],
): EnvGroups {
  const rows = new Map<string, EnvRow>();
  for (const v of status?.vars ?? []) rows.set(v.name, { ...v });
  for (const r of reads) {
    const row = rows.get(r.name);
    if (row) {
      if (!row.read) row.read = r;
    } else if (isSettable(r.name)) {
      rows.set(r.name, {
        name: r.name,
        status: "missing",
        uses: [`${r.file}:${r.line}`],
        public: isPublicName(r.name),
        read: r,
      });
    }
  }
  const groups: EnvGroups = { needed: [], other: [], set: [] };
  for (const row of rows.values()) {
    if (row.status === "provided" || row.status === "repo")
      groups.set.push(row);
    else if (row.read) groups.needed.push(row);
    else groups.other.push(row);
  }
  const byName = (a: EnvRow, b: EnvRow) => a.name.localeCompare(b.name);
  groups.needed.sort(byName);
  groups.other.sort((a, b) =>
    a.status === b.status ? byName(a, b) : a.status === "missing" ? -1 : 1,
  );
  groups.set.sort(byName);
  return groups;
}
