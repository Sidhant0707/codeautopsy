import { createHash, randomBytes } from "crypto";
import { createClient as createAdminClient } from "@supabase/supabase-js";

export function generateApiKey(): { raw: string; hash: string } {
  const raw = "cak_" + randomBytes(32).toString("hex");
  const hash = createHash("sha256").update(raw).digest("hex");
  return { raw, hash };
}

export async function validateApiKey(raw: string) {
  const hash = createHash("sha256").update(raw).digest("hex");

  const url        = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_KEY;

  if (!url || !serviceKey) {
    throw new Error(
      `[api-keys] Missing env vars — URL: ${!!url}, SERVICE_KEY: ${!!serviceKey}`,
    );
  }

  const supabaseAdmin = createAdminClient(url, serviceKey);

  // ✅ Single declaration — both data AND error destructured
  const { data, error } = await supabaseAdmin
    .from("api_keys")
    .select("id, user_id, is_active")
    .eq("key_hash", hash)
    .eq("is_active", true)
    .single();

  if (error) {
    // PGRST116 = no rows found: the key is unknown or revoked.
    if (error.code === "PGRST116") return null;
    // Anything else means keys couldn't be checked right now. Throwing lets the
    // caller answer 503 instead of telling a key holder their key is invalid.
    throw new Error(`[api-keys] Supabase query error: ${error.code || "unknown"} ${error.message}`);
  }

  if (data) {
    // Fire-and-forget timestamp update — failures are logged, not thrown
    supabaseAdmin
      .from("api_keys")
      .update({ last_used_at: new Date().toISOString() })
      .eq("id", data.id)
      .then(({ error: updateError }) => {
        if (updateError) {
          console.error("[api-keys] Failed to update last_used_at:", updateError.message);
        }
      });
  }

  return data ?? null;
}