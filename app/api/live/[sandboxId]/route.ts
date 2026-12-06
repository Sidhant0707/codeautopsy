// app/api/live/[sandboxId]/route.ts
// Live X-ray session control: PATCH keeps the sandbox alive while the tab is
// open (up to the session limit), DELETE stops it.

import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase-server";
import { isAdmin } from "@/lib/usage";
import { liveSettings } from "@/lib/live/config";
import { clearActive, getActive, ownerOf } from "@/lib/live/quota";
import { keepAlive, stopSandbox } from "@/lib/live/providers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ID = /^[A-Za-z0-9-]{3,80}$/;

function json(status: number, body: unknown) {
  return NextResponse.json(body, { status, headers: { "cache-control": "no-store" } });
}

type Loaded =
  | { error: NextResponse; owner?: undefined; active?: undefined }
  | { error?: undefined; owner: string; active: NonNullable<Awaited<ReturnType<typeof getActive>>> };

async function load(sandboxId: string): Promise<Loaded> {
  if (!ID.test(sandboxId)) return { error: json(400, { error: "BAD_REQUEST", message: "Invalid sandbox id." }) };
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: json(401, { error: "SIGN_IN_REQUIRED", message: "Sign in first." }) };
  const owner = await ownerOf(sandboxId);
  if (!owner || (owner !== user.id && !isAdmin(user.email))) {
    return { error: json(404, { error: "NOT_FOUND", message: "No running session with that id." }) };
  }
  const active = await getActive(owner);
  if (!active || active.sandboxId !== sandboxId) {
    return { error: json(410, { error: "SESSION_ENDED", message: "This session has ended." }) };
  }
  return { owner, active };
}

type Ctx = { params: Promise<{ sandboxId: string }> };

export async function PATCH(_req: NextRequest, ctx: Ctx) {
  const { sandboxId } = await ctx.params;
  const r = await load(sandboxId);
  if (r.error) return r.error;
  const { owner, active } = r;
  const endsAt = active.startedAt + active.maxSessionMs;
  if (Date.now() >= endsAt) {
    await stopSandbox(active.provider, sandboxId).catch(() => {});
    await clearActive(owner, sandboxId);
    return json(410, { error: "SESSION_ENDED", message: "This session reached its time limit." });
  }
  const ms = Math.min(liveSettings().idleTimeoutMs, endsAt - Date.now());
  try {
    await keepAlive(active.provider, sandboxId, ms);
  } catch {
    await clearActive(owner, sandboxId);
    return json(410, { error: "SESSION_ENDED", message: "The sandbox is no longer running." });
  }
  return json(200, { expiresAt: Date.now() + ms, endsAt });
}

export async function DELETE(_req: NextRequest, ctx: Ctx) {
  const { sandboxId } = await ctx.params;
  const r = await load(sandboxId);
  if (r.error) {
    // Already gone counts as stopped.
    return r.error.status === 410 ? json(200, { ok: true }) : r.error;
  }
  await stopSandbox(r.active.provider, sandboxId).catch(() => {});
  await clearActive(r.owner, sandboxId);
  return json(200, { ok: true });
}
