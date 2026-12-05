// Single source of truth for Groq model IDs and token budgets.
// Model IDs must include the vendor prefix (e.g. "openai/").
// Override via env vars so a future deprecation needs no code change.
export const GROQ_MODELS = {
  primary: process.env.GROQ_MODEL_PRIMARY || "openai/gpt-oss-120b",
  fast: process.env.GROQ_MODEL_FAST || "openai/gpt-oss-20b",
};

// gpt-oss models reason before answering, and that reasoning uses output tokens.
export function reasoningParams(model: string): { reasoning_effort?: "low" } {
  return model.startsWith("openai/gpt-oss") ? { reasoning_effort: "low" } : {};
}

// Sized for Groq's published 8,000 tokens-per-minute limit on gpt-oss models:
// prompt (about 4,000-5,000 tokens) plus completion must fit in one request.
export const ANALYSIS_LIMITS = {
  maxFiles: 20,
  totalFileChars: 11_000,
  maxCharsPerFile: 2_000,
  maxListItems: 10,
  maxCompletionTokens: 3_000,
};

export const PR_DIFF_MAX_CHARS = 12_000;
export const SOURCE_MAX_CHARS = 12_000;
export const MAX_COMPLETION_TOKENS = 3_000;

// Chat history limits, so long conversations cannot outgrow the token limit
export const CHAT_MAX_MESSAGES = 6;
export const CHAT_MAX_MESSAGE_CHARS = 2_000;
