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

// Daily counters live for two days, so the one for "today" never expires mid-day.
const COUNTER_TTL_S = 2 * 24 * 3600;

const userRunsKey = (userId: string, day: string) => `live:runs:${userId}:${day}`;
const freeRunsKey = (day: string) => `live:free-runs:${day}`;

export interface TakeResult {
  ok: boolean;
  /** The count this attempt would have reached. */
  used: number;
  limit: number;
  /** The UTC day the run was counted on. Refund with it, so a start that straddles midnight gives back the right day's run. */
  day: string;
}

/**
 * Adds one to a daily counter if that stays within `limit`. A rejected attempt
 * isn't kept, so the counter never passes the limit and a later refund always
 * frees a real slot.
 */
async function takeOne(key: string, day: string, limit: number): Promise<TakeResult> {
  if (hasRedis()) {
    const used = await redis.incr(key);
    if (used === 1) await redis.expire(key, COUNTER_TTL_S);
    if (used > limit) await redis.decr(key);
    return { ok: used <= limit, used, limit, day };
  }
  const used = Number((await getKey(key)) || 0) + 1;
  if (used <= limit) await setKey(key, String(used), COUNTER_TTL_S * 1000);
  return { ok: used <= limit, used, limit, day };
}

async function giveOneBack(key: string): Promise<void> {
  if (hasRedis()) {
    const left = await redis.decr(key);
    if (left < 0) await redis.set(key, 0, { ex: COUNTER_TTL_S });
    return;
  }
  const used = Number((await getKey(key)) || 0);
  if (used > 0) await setKey(key, String(used - 1), COUNTER_TTL_S * 1000);
}

async function readCount(key: string): Promise<number> {
  const n = Number(await getKey(key));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Counts a run and returns false when the user is over today's limit. */
export function consumeRun(userId: string, limit: number): Promise<TakeResult> {
  const day = today();
  return takeOne(userRunsKey(userId, day), day, limit);
}

/** Runs counted today, without counting a new one. */
export function getRunsUsed(userId: string): Promise<number> {
  return readCount(userRunsKey(userId, today()));
}

/** Gives a run back when starting failed for a reason that isn't the user's (download or sandbox errors). */
export function refundRun(userId: string, day: string = today()): Promise<void> {
  return giveOneBack(userRunsKey(userId, day));
}

/**
 * Free runs also share one budget per UTC day across all free accounts, so a
 * sudden wave of sign-ups can't use up the sandbox credit. Specialist and admin
 * runs never touch it.
 */
export function consumeFreeRun(limit: number): Promise<TakeResult> {
  const day = today();
  return takeOne(freeRunsKey(day), day, limit);
}

/** Free runs started today across the whole site. */
export function getFreeRunsUsed(): Promise<number> {
  return readCount(freeRunsKey(today()));
}

/** Gives a free run back to the site-wide budget of the day it was counted on. */
export function refundFreeRun(day: string = today()): Promise<void> {
  return giveOneBack(freeRunsKey(day));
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
