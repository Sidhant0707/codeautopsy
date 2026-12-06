// lib/live/quota.ts
// Daily run limits, one running sandbox per user, and sandbox ownership.
// Uses Upstash Redis when configured, otherwise an in-memory map (local dev).

import { redis } from "@/lib/ratelimit";

interface MemoryEntry {
  value: string;
  expires: number;
}
const memory: Map<string, MemoryEntry> =
  ((globalThis as Record<string, unknown>).__codeautopsyLiveMemory as Map<string, MemoryEntry>) ||
  ((globalThis as Record<string, unknown>).__codeautopsyLiveMemory = new Map<string, MemoryEntry>());

function hasRedis(): boolean {
  return !!process.env.UPSTASH_REDIS_REST_URL && !!process.env.UPSTASH_REDIS_REST_TOKEN;
}

async function getKey(key: string): Promise<string | null> {
  if (hasRedis()) {
    const v = await redis.get<string>(key);
    return v === null || v === undefined ? null : typeof v === "string" ? v : JSON.stringify(v);
  }
  const e = memory.get(key);
  if (!e) return null;
  if (e.expires < Date.now()) {
    memory.delete(key);
    return null;
  }
  return e.value;
}

async function setKey(key: string, value: string, ttlMs: number): Promise<void> {
  if (hasRedis()) {
    await redis.set(key, value, { px: Math.max(1000, Math.round(ttlMs)) });
    return;
  }
  memory.set(key, { value, expires: Date.now() + ttlMs });
}

async function delKey(key: string): Promise<void> {
  if (hasRedis()) {
    await redis.del(key);
    return;
  }
  memory.delete(key);
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Counts a run and returns false when the user is over today's limit. */
export async function consumeRun(userId: string, limit: number): Promise<{ ok: boolean; used: number; limit: number }> {
  const key = `live:runs:${userId}:${today()}`;
  if (hasRedis()) {
    const used = await redis.incr(key);
    if (used === 1) await redis.expire(key, 2 * 24 * 3600);
    return { ok: used <= limit, used, limit };
  }
  const used = Number((await getKey(key)) || 0) + 1;
  await setKey(key, String(used), 2 * 24 * 3600 * 1000);
  return { ok: used <= limit, used, limit };
}

/** Runs counted today, without counting a new one. */
export async function getRunsUsed(userId: string): Promise<number> {
  const n = Number(await getKey(`live:runs:${userId}:${today()}`));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Gives a run back when starting failed for a reason that isn't the user's (download or sandbox errors). */
export async function refundRun(userId: string): Promise<void> {
  const key = `live:runs:${userId}:${today()}`;
  if (hasRedis()) {
    const left = await redis.decr(key);
    if (left < 0) await redis.set(key, 0, { ex: 2 * 24 * 3600 });
    return;
  }
  const used = Number((await getKey(key)) || 0);
  if (used > 0) await setKey(key, String(used - 1), 2 * 24 * 3600 * 1000);
}

export interface ActiveSandbox {
  sandboxId: string;
  provider: "e2b" | "local";
  startedAt: number;
  maxSessionMs: number;
  repo: string;
}

export async function getActive(userId: string): Promise<ActiveSandbox | null> {
  const raw = await getKey(`live:active:${userId}`);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as ActiveSandbox;
  } catch {
    return null;
  }
}

export async function setActive(userId: string, rec: ActiveSandbox): Promise<void> {
  const ttl = rec.maxSessionMs + 5 * 60_000;
  await setKey(`live:active:${userId}`, JSON.stringify(rec), ttl);
  await setKey(`live:owner:${rec.sandboxId}`, userId, ttl);
}

export async function clearActive(userId: string, sandboxId: string): Promise<void> {
  const current = await getActive(userId);
  if (current && current.sandboxId === sandboxId) await delKey(`live:active:${userId}`);
  await delKey(`live:owner:${sandboxId}`);
}

export async function ownerOf(sandboxId: string): Promise<string | null> {
  return getKey(`live:owner:${sandboxId}`);
}
