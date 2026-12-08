<div align="center">
  <img src="./public/codeautopsy-logo1.png" alt="CodeAutopsy Logo" width="80" height="80" />
  <h1>CodeAutopsy</h1>
  <p>Codebase intelligence platform. Point it at any GitHub repository — public or private — and get a complete architectural analysis in seconds.</p>

  <img src="https://img.shields.io/badge/Deployed-Vercel-black?style=for-the-badge&logo=vercel" alt="Deployed on Vercel" />
  <img src="https://img.shields.io/badge/AI-Cerebras-orange?style=for-the-badge" alt="Powered by Cerebras" />
  <img src="https://img.shields.io/badge/Marketplace-GitHub_Action-2ea44f?style=for-the-badge&logo=github" alt="GitHub Action" />
  <br/>
  <a href="https://codeautopsy-lyart.vercel.app/analyze?repo=Sidhant0707/codeautopsy">
    <img src="https://codeautopsy-lyart.vercel.app/api/badge?repo=Sidhant0707/codeautopsy&v=1" alt="CodeAutopsy Health" />
  </a>

<br/><br/>
<br/>
<a href="https://codeautopsy-lyart.vercel.app">
<img src="https://img.shields.io/badge/⚡ Try it Live — codeautopsy--lyart.vercel.app-%230b1120?style=for-the-badge&logoColor=white" />
</a>
<br/>

</div>

---

## What it does

Understanding a large unfamiliar codebase takes hours. Reviewing a PR without knowing its blast radius is a gamble. CodeAutopsy solves both.

Six analysis modules run on every repository:

| Module                | What it does                                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------------------------------ |
| **Blueprint Map**     | Interactive dependency graph with 3 visualization modes — dependency flow, folder structure, codebase weight |
| **Risk Radar**        | Finds articulation points, bridge edges, circular dependencies, and orphaned code                            |
| **Diagnostic Engine** | CFG analysis for unreachable code, missing error handling, and infinite loops                                |
| **PR Impact**         | Blast radius prediction before a change ships                                                                |
| **Arch Insights**     | Ranks files by architectural influence using PageRank and betweenness centrality                             |
| **Read Docs**         | Instant documentation and onboarding guide for any repo                                                      |

---

## This is not an AI wrapper

Most "AI code analysis" tools dump a repository into an LLM and hope for the best.

CodeAutopsy runs four deterministic layers before any AI call is made:

**Layer 1 — Repository Parser**
Downloads the whole repository at its latest commit in a single request (GitHub's tarball endpoint), falling back to per-file fetches if that fails. Filters noise intelligently — ignores `node_modules`, `dist`, lock files, binaries. Detects entry points from framework conventions (Next.js, Remix, SvelteKit, Python apps) and `package.json`.

**Layer 2 — Static Analysis Engine**
This is where the real work happens. Regex parsing extracts static imports, dynamic `import()`, `require()` and Python imports across the codebase. Imports are resolved with `tsconfig`/`jsconfig` path aliases (including `extends` and per-package configs in monorepos) and workspace package names. Fan-in scores are computed to identify core utility modules. Files are ranked by architectural significance using Fan-in + Depth + Role weighting.

The graph analysis uses:

- **Tarjan's algorithm** — articulation point detection and import-cycle detection
- **Brandes' algorithm** — betweenness centrality scoring
- **PageRank** — architectural hub identification
- **Force-directed layout** — interactive dependency visualization

No AI is involved in this layer. The structural risks are real because the math is real.

**Layer 3 — Structured AI Analysis**
Only the top-ranked files reach the LLM — preventing "lost in the middle" degradation. Output is forced into a strict typed JSON schema for consistent rendering. PR diffs are pre-scanned locally for hardcoded secrets before anything reaches the AI. If secrets are found, risk assessments are physically overridden to HIGH RISK regardless of what the LLM returns.

**Layer 4 — Infrastructure**
Supabase PostgreSQL caching keyed by `repo_url + commit_sha + analysis_version`. Upstash Redis rate limiting (3 analyses/day without signing in, 5 signed in, 100 on Specialist). `@supabase/ssr` for stateless auth and private repo token injection.

---

## Private repos and pull request comments (GitHub App)

Private repositories are read through the **CodeAutopsy GitHub App**, which only gets read access to the code of the repos you choose. Signed-in users can analyze a private repo when the app is installed on it and their GitHub account can see the repo (Specialist plan).

The same app posts a **blast-radius comment on every pull request**: which files import the changed files (up to 3 levels), which pages and API routes are affected, and a check for secrets in added lines. It updates one comment on each push instead of adding new ones.

### Setting up the app (once, free)

1. Go to **GitHub → Settings → Developer settings → GitHub Apps → New GitHub App**.
2. Fill in:
   - **Name:** e.g. `CodeAutopsy` (its URL name becomes the slug below)
   - **Homepage URL:** `https://codeautopsy-lyart.vercel.app`
   - **Webhook URL:** `https://codeautopsy-lyart.vercel.app/api/webhooks/github`
   - **Webhook secret:** a long random string (`openssl rand -hex 32`)
3. **Repository permissions:** Contents → Read-only, Metadata → Read-only, Pull requests → Read and write. Nothing else.
4. **Subscribe to events:** Pull request.
5. **Where can this app be installed:** Any account.
6. Create it, then **Generate a private key** (downloads a `.pem` file).
7. Add these environment variables in Vercel (Production and Preview), then redeploy:

```env
GITHUB_APP_ID=123456                       # "App ID" on the app's page
GITHUB_APP_PRIVATE_KEY=-----BEGIN RSA...   # the whole .pem file (newlines or \n are both fine)
GITHUB_APP_WEBHOOK_SECRET=...              # the webhook secret from step 2
NEXT_PUBLIC_GITHUB_APP_SLUG=codeautopsy    # from https://github.com/apps/<slug>
# Optional: also cache private analyses in the analyses table. Only turn this on
# after confirming its row-level security lets users read only their own rows.
# STORE_PRIVATE_ANALYSES=true
```

Install link for users: `https://github.com/apps/<slug>/installations/new`.

---

## Live X-ray (run the repo, watch the code work)

The **Live X-ray** tab builds the repository in a private cloud sandbox and opens the running app inside CodeAutopsy. Click something in the app and a 3D replay shows the path that click took: the component that rendered the button, the handler, every function it called (with the real arguments and return values), the request, the server route and functions that handled it, and the queries sent to the database. Hovering the app in **Inspect** mode shows which file renders each element.

How it works:

1. `/api/live/start` creates an [E2B](https://e2b.dev) sandbox, downloads the repo at the analysed commit and starts `live-runner/src/runner.mjs` inside it.
2. The runner installs dependencies, then starts the app's dev servers with a Babel transform that wraps the project's functions (not `node_modules`) and tags JSX elements with their source location. The page and the Node servers report calls, requests and queries as they happen.
3. The browser receives the page's events over `postMessage` and the server's over a token-protected event stream, joins the two (W3C `traceparent`, or method + path + time), and replays each interaction in React Three Fiber.

**Runs:** Next.js, Vite (React; in Vue and Svelte apps the `.js`/`.ts` code is traced, not the `.vue`/`.svelte` components), Create React App, and Node servers (Express, Fastify, Koa, Hono, NestJS, Hapi …) in JavaScript or TypeScript, with npm, pnpm, yarn or bun. Postgres, MySQL, Redis and MongoDB traffic is recognised. Apps start with the values from `.env.example` (no real secrets are copied in), so features that need external accounts may not work.

### Setting it up (free tier)

1. Create an E2B account (the Hobby plan is free, with a one-time usage credit) and copy an API key.
2. Put the key in `.env.local` as `E2B_API_KEY=...`, then build the sandbox image once (Node 22, 2 vCPU, 4 GB) with `npm run live:template`. Without it, runs use E2B's smaller default image.
3. Add `E2B_API_KEY` to Vercel (Production and Preview) and redeploy.

```env
E2B_API_KEY=e2b_...
# Optional (defaults shown)
# LIVE_E2B_TEMPLATE=codeautopsy-live
# LIVE_RUNS_PER_DAY_FREE=1           # 0 makes running repos Specialist-only
# LIVE_RUNS_PER_DAY_PRO=10
# LIVE_RUNS_PER_DAY_FREE_TOTAL=100   # free runs a day across all free accounts; caps sandbox spend
# LIVE_MAX_SESSION_MS_FREE=600000    # 10 minutes
# LIVE_MAX_SESSION_MS_PRO=1800000    # 30 minutes (E2B Hobby sessions end at 1 hour)
# LIVE_IDLE_TIMEOUT_MS=600000        # stop when the page hasn't checked in for 10 minutes
# LIVE_PROVIDER=none                 # turn Live X-ray off
```

Runs are billed by E2B per second while a sandbox is alive; a sandbox stops when the user presses Stop, leaves the page, goes idle or reaches the session cap. Signed-in users get a daily number of runs and one sandbox at a time, and free runs also share one site-wide budget per day; a run that fails to start isn't counted against either.

**App settings.** Repos run without their owner's secrets, so apps that need API keys stop where they read them. The sandbox lists the environment variables the code reads (and flags the ones the running app read with no value), and the panel's **Settings** lets people paste values for that one sandbox. Values go from the browser straight to the sandbox (never through CodeAutopsy's server), are kept in memory only, are masked in logs, replays and downloaded sessions, and are gone when the sandbox stops. Adding settings restarts the app in the same sandbox, so it doesn't use another run.

**Without E2B (local development only):** `LIVE_PROVIDER=local` runs the sandbox runner as a process on your own machine. It downloads the repository and runs its `npm install` and dev servers there, so only use it with repositories you trust. It is ignored in production builds.

**Security notes:** GitHub tokens never enter the sandbox (for private repos the server fetches a short-lived download link). Sandbox URLs are created public but unguessable, because the browser loads the app and its event stream from them directly (E2B's private-URL header can't be sent from an iframe), and every request to the event endpoint also needs the session's token, `.env` files and keys are never served as source, the app runs in a sandboxed iframe, and sandboxes are tied to the user who started them.

**Developing it:** the sandbox code lives in `live-runner/src` and is bundled into `public/live-runner/` by `npm run live:build` (this runs automatically before `dev` and `build`). `npm run live:test` tests the instrumentation; `lib/__tests__/live-xray.test.ts` covers trace joining and the 3D layout. `live-runner/fixtures/todo-vite-express` is a small app to try it on, and `public/live-demo/recording.json` is the recorded session behind "Watch a recorded demo".

---

## GitHub Action

Make your repository self-documenting. The CodeAutopsy Action automatically generates and injects a live architecture map into your README on every push.

**1. Add the map beacon to your README:**

```html
<!-- CODEAUTOPSY_MAP_START -->
<!-- CODEAUTOPSY_MAP_END -->
```

**2. Add the workflow:**

```yaml
name: Update Architecture Map

on:
  push:
    branches: [main, master]

jobs:
  update-map:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: CodeAutopsy Architecture Sync
        uses: Sidhant0707/codeautopsy-action@v1.0.0
        with:
          github_token: ${{ secrets.GITHUB_TOKEN }}
```

---

## Tech stack

| Layer               | Technology                                       |
| ------------------- | ------------------------------------------------ |
| Frontend            | Next.js (App Router), TailwindCSS, Framer Motion |
| Graph Visualization | React Flow, D3.js                                |
| 3D Replay           | three.js, React Three Fiber, drei                |
| Code Sandboxes      | E2B                                              |
| AI Analysis         | Groq — GPT-OSS 120B                              |
| Repo Chat           | Groq — GPT-OSS 20B (free), 120B (Pro)            |
| Data Fetching       | GitHub REST API, Git Trees API                   |
| Database & Auth     | Supabase (PostgreSQL)                            |
| Rate Limiting       | Upstash Redis                                    |
| Diagrams            | Mermaid.js                                       |
| Deployment          | Vercel                                           |

---

## Running locally

```bash
git clone https://github.com/Sidhant0707/codeautopsy
cd codeautopsy
npm install
```

Create `.env.local`:

```env
GITHUB_TOKEN=your_github_token
GITHUB_FALLBACK_TOKEN=your_fallback_token
GROQ_API_KEY=your_groq_api_key
GEMINI_API_KEY=your_gemini_api_key
# GitHub App (private repos + PR comments), see "Setting up the app" above
GITHUB_APP_ID=your_app_id
GITHUB_APP_PRIVATE_KEY=your_app_private_key_pem
GITHUB_APP_WEBHOOK_SECRET=your_app_webhook_secret
NEXT_PUBLIC_GITHUB_APP_SLUG=your_app_slug
USE_CEREBRAS_FOR_ANALYSIS=true
# Optional model overrides
# GROQ_MODEL_PRIMARY=openai/gpt-oss-120b
# GROQ_MODEL_FAST=openai/gpt-oss-20b
NEXT_PUBLIC_SUPABASE_URL=your_supabase_url
NEXT_PUBLIC_SUPABASE_ANON_KEY=your_supabase_anon_key
SUPABASE_SERVICE_KEY=your_supabase_service_key
UPSTASH_REDIS_REST_URL=your_upstash_url
UPSTASH_REDIS_REST_TOKEN=your_upstash_token
# Live X-ray (optional), see "Live X-ray" above
E2B_API_KEY=your_e2b_api_key
```

```bash
npm run dev
```

---

## Contributing

The areas that would benefit most from contribution right now:

- Additional language support for the static analysis engine
- More graph algorithm implementations
- New LLM provider integrations
- UI improvements to the visualization layers

Fork the repo, create a feature branch, open a PR. See `CONTRIBUTING.md` for architecture guidelines.

---

## License

MIT — see `LICENSE` for details.

---

Built by [Sidhant Kumar](https://github.com/Sidhant0707) — CS student at GLBITM, Greater Noida.  
[LinkedIn](https://linkedin.com/in/sidhant07) · [Live demo](https://codeautopsy-lyart.vercel.app)
