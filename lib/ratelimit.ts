import { Redis } from "@upstash/redis";
import { Ratelimit } from "@upstash/ratelimit";

export const redis = new Redis({
  url: process.env.UPSTASH_REDIS_REST_URL!,
  token: process.env.UPSTASH_REDIS_REST_TOKEN!,
});

export const ratelimitApiKey = new Ratelimit({
  redis: redis,                   // same redis instance already initialized
  limiter: Ratelimit.slidingWindow(30, "1 h"),
  analytics: true,
  prefix: "@upstash/ratelimit/api_key",  // separate prefix = separate bucket
});

export const ratelimitChatAnon = new Ratelimit({
  redis: redis,
  limiter: Ratelimit.slidingWindow(10, "24 h"),
  analytics: true,
  prefix: "@upstash/ratelimit/chat_anon",
});

export const ratelimitFree = new Ratelimit({
  redis: redis,
  limiter: Ratelimit.slidingWindow(3, "24 h"),
  analytics: true,
  prefix: "@upstash/ratelimit/free",
});

export const ratelimitAuth = new Ratelimit({
  redis: redis,
  limiter: Ratelimit.slidingWindow(10, "24 h"),
  analytics: true,
  prefix: "@upstash/ratelimit/auth",
});

export const ratelimitPro = new Ratelimit({
  redis: redis,
  limiter: Ratelimit.slidingWindow(100, "24 h"), 
  analytics: true,
  prefix: "@upstash/ratelimit/pro",
});

// Re-running or reloading a repo already counted today: not an autopsy, but capped
// so reloads can't be used to run the pipeline without limit. Per user or IP.
export const ratelimitRepeat = new Ratelimit({
  redis: redis,
  limiter: Ratelimit.slidingWindow(50, "24 h"),
  analytics: true,
  prefix: "@upstash/ratelimit/repeat",
});

// Doctor diagnoses for signed-out visitors, per IP (signed-in users are counted in debug_analyses).
export const ratelimitDebugAnon = new Ratelimit({
  redis: redis,
  limiter: Ratelimit.slidingWindow(3, "24 h"),
  analytics: true,
  prefix: "@upstash/ratelimit/debug_anon",
});