// Builds the E2B sandbox template used by Live X-ray (run once, and again to update it):
//   npm run live:template
// Reads E2B_API_KEY from the environment or from .env.local / .env, like Next.js.
// The template is Node 22 with corepack, 2 vCPUs and 4 GB of memory, which is
// what `npm install` + `next dev` need. Without it, Live X-ray falls back to
// E2B's default "base" image (smaller, older Node).
import { Template, defaultBuildLogger } from "e2b";

// Plain `node` doesn't read .env files; load them the same way Next.js does.
try {
  const env = await import("@next/env");
  (env.loadEnvConfig ?? env.default.loadEnvConfig)(process.cwd(), true);
} catch {
  for (const file of [".env.development.local", ".env.local", ".env.development", ".env"]) {
    try {
      process.loadEnvFile(file); // never overrides values that are already set
    } catch {
      /* no such file */
    }
  }
}

if (!process.env.E2B_API_KEY) {
  console.error("E2B_API_KEY isn't set. Add it to .env.local (keys: https://e2b.dev/dashboard), then run this again.");
  process.exit(1);
}

const name = process.env.LIVE_E2B_TEMPLATE || "codeautopsy-live";
const template = Template()
  .fromNodeImage("22")
  .runCmd("corepack enable", { user: "root" })
  .setWorkdir("/home/user");

const info = await Template.build(template, name, {
  cpuCount: Number(process.env.LIVE_E2B_CPUS || 2),
  memoryMB: Number(process.env.LIVE_E2B_MEMORY_MB || 4096),
  onBuildLogs: defaultBuildLogger(),
});
console.log(`Built template "${name}"`, info);
