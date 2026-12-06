// lib/github/pr-webhook.ts
//
// Handles a pull_request event from the CodeAutopsy GitHub App: builds the
// import graph at the PR's head commit, computes the blast radius of the
// changed files, and posts (or updates) one comment on the PR.

import { getInstallationToken } from "@/lib/github/app";
import { fetchRepoSnapshot } from "@/lib/github/snapshot";
import { buildDependencyGraph } from "@/lib/dependency-graph";
import { detectEntryPoints, isRunnableScript } from "@/lib/entry-points";
import { wantsContent } from "@/lib/pipeline/ast-pipeline";
import {
  PR_COMMENT_MARKER,
  computePrImpact,
  renderPrImpactComment,
  scanPatchesForSecrets,
  type ChangedFile,
  type PrImpact,
} from "@/lib/github/pr-impact";

const API = "https://api.github.com";
const NAME = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
const SHA = /^[0-9a-f]{40}$/i;
const MAX_PR_FILE_PAGES = 3; // 300 files

export interface PullRequestEvent {
  action?: string;
  installation?: { id?: number };
  repository?: { name?: string; owner?: { login?: string } };
  pull_request?: { number?: number; draft?: boolean; head?: { sha?: string } };
}

export const HANDLED_PR_ACTIONS = new Set(["opened", "synchronize", "reopened", "ready_for_review"]);

/** Pulls the fields we need out of the payload, rejecting anything malformed. */
export function parsePullRequestEvent(payload: PullRequestEvent) {
  const owner = payload.repository?.owner?.login;
  const repo = payload.repository?.name;
  const prNumber = payload.pull_request?.number;
  const headSha = payload.pull_request?.head?.sha;
  const installationId = payload.installation?.id;
  if (
    typeof owner !== "string" || !NAME.test(owner) ||
    typeof repo !== "string" || !NAME.test(repo) ||
    !Number.isInteger(prNumber) || (prNumber as number) <= 0 ||
    typeof headSha !== "string" || !SHA.test(headSha) ||
    !Number.isInteger(installationId)
  ) {
    return null;
  }
  return { owner, repo, prNumber: prNumber as number, headSha, installationId: installationId as number };
}

function headers(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

async function listChangedFiles(owner: string, repo: string, prNumber: number, token: string): Promise<ChangedFile[]> {
  const files: ChangedFile[] = [];
  for (let page = 1; page <= MAX_PR_FILE_PAGES; page++) {
    const res = await fetch(`${API}/repos/${owner}/${repo}/pulls/${prNumber}/files?per_page=100&page=${page}`, {
      headers: headers(token),
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`PR files request failed: ${res.status}`);
    const batch = (await res.json()) as unknown;
    if (!Array.isArray(batch)) throw new Error("Unexpected PR files response from GitHub");
    files.push(...(batch as ChangedFile[]).map((f) => ({ filename: f.filename, status: f.status, patch: f.patch })));
    if (batch.length < 100) break;
  }
  return files;
}

async function upsertComment(owner: string, repo: string, prNumber: number, body: string, token: string): Promise<"created" | "updated"> {
  const list = await fetch(`${API}/repos/${owner}/${repo}/issues/${prNumber}/comments?per_page=100`, {
    headers: headers(token),
    cache: "no-store",
  });
  const comments = list.ok ? ((await list.json()) as Array<{ id: number; body?: string; performed_via_github_app?: unknown }>) : [];
  const existing = comments.find((c) => c.body?.startsWith(PR_COMMENT_MARKER) && c.performed_via_github_app);

  const res = await fetch(
    existing
      ? `${API}/repos/${owner}/${repo}/issues/comments/${existing.id}`
      : `${API}/repos/${owner}/${repo}/issues/${prNumber}/comments`,
    {
      method: existing ? "PATCH" : "POST",
      headers: { ...headers(token), "Content-Type": "application/json" },
      body: JSON.stringify({ body }),
    },
  );
  if (!res.ok) throw new Error(`Posting the PR comment failed: ${res.status}`);
  return existing ? "updated" : "created";
}

export async function handlePullRequestEvent(
  payload: PullRequestEvent,
  appBaseUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "https://codeautopsy-lyart.vercel.app",
): Promise<{ status: "skipped" | "created" | "updated"; reason?: string; affected?: number }> {
  if (!HANDLED_PR_ACTIONS.has(payload.action ?? "")) return { status: "skipped", reason: "action" };
  if (payload.pull_request?.draft) return { status: "skipped", reason: "draft" };
  const pr = parsePullRequestEvent(payload);
  if (!pr) return { status: "skipped", reason: "invalid payload" };

  const token = await getInstallationToken(pr.installationId, pr.repo, {
    contents: "read",
    metadata: "read",
    pull_requests: "write",
  });

  const changedFiles = await listChangedFiles(pr.owner, pr.repo, pr.prNumber, token);
  const secrets = scanPatchesForSecrets(changedFiles);

  let impact: PrImpact | null = null;
  let graphFiles = 0;
  let note: string | undefined;
  try {
    const snapshot = await fetchRepoSnapshot({
      owner: pr.owner,
      repo: pr.repo,
      ref: pr.headSha,
      token,
      wantContent: wantsContent,
    });
    const allPaths = snapshot.entries.map((e) => e.path);
    const graph = buildDependencyGraph(snapshot.files, allPaths);
    graphFiles = Object.keys(graph).length;
    const packageJsons = snapshot.files.filter((f) => /(^|\/)package\.json$/.test(f.path));
    const runnable = snapshot.files.filter((f) => isRunnableScript(f.path, f.content)).map((f) => f.path);
    impact = computePrImpact(graph, changedFiles, detectEntryPoints(Object.keys(graph), packageJsons, runnable));
    if (snapshot.truncated) note = "Large repository: some files weren't read, so the numbers may be low.";
  } catch (err) {
    note = `The import graph couldn't be built (${err instanceof Error ? err.message : "unknown error"}).`;
  }

  const body = renderPrImpactComment({
    impact,
    secrets,
    headSha: pr.headSha,
    graphFiles,
    reportUrl: `${appBaseUrl}/analyze?repo=${encodeURIComponent(`https://github.com/${pr.owner}/${pr.repo}`)}`,
    note,
  });
  const status = await upsertComment(pr.owner, pr.repo, pr.prNumber, body, token);
  return { status, affected: impact?.affected.length };
}
