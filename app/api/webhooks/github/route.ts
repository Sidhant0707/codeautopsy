// app/api/webhooks/github/route.ts
//
// Webhook for the CodeAutopsy GitHub App. On pull_request events it posts (and
// keeps updated) one blast-radius comment, computed from the import graph.
// Work runs after the response so GitHub's 10-second delivery timeout is met.

import { NextRequest, NextResponse, after } from "next/server";
import { isValidSignature } from "@/lib/github/webhook";
import { isGitHubAppConfigured } from "@/lib/github/app";
import { HANDLED_PR_ACTIONS, handlePullRequestEvent, type PullRequestEvent } from "@/lib/github/pr-webhook";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  // Fail closed: without a secret we cannot tell GitHub from anyone else.
  const secret = process.env.GITHUB_APP_WEBHOOK_SECRET ?? process.env.GITHUB_WEBHOOK_SECRET;
  if (!secret) {
    console.error("GITHUB_APP_WEBHOOK_SECRET is not set; rejecting webhook.");
    return NextResponse.json({ error: "Webhook not configured" }, { status: 503 });
  }

  const rawBody = await req.text();
  if (!isValidSignature(rawBody, req.headers.get("x-hub-signature-256"), secret)) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  const event = req.headers.get("x-github-event");
  if (event === "ping") return NextResponse.json({ message: "pong" });
  if (event !== "pull_request") return NextResponse.json({ message: "Ignored event" });

  if (!isGitHubAppConfigured()) {
    return NextResponse.json({ message: "GitHub App credentials are not configured" }, { status: 503 });
  }

  let payload: PullRequestEvent;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  if (!HANDLED_PR_ACTIONS.has(payload.action ?? "") || payload.pull_request?.draft) {
    return NextResponse.json({ message: "Ignored action" });
  }

  const delivery = req.headers.get("x-github-delivery") ?? "unknown";
  after(async () => {
    try {
      const result = await handlePullRequestEvent(payload);
      console.log(`[github-app] delivery ${delivery}:`, result);
    } catch (err) {
      console.error(`[github-app] delivery ${delivery} failed:`, err);
    }
  });

  return NextResponse.json({ message: "Accepted" }, { status: 202 });
}
