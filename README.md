<div align="center">

<img src="./docs/assets/hero.svg" alt="CodeAutopsy: the architecture, risks and blast radius of any GitHub repo, in seconds" width="100%" />

<br/>

<a href="https://codeautopsy-lyart.vercel.app"><img src="https://img.shields.io/badge/Try_it_live-codeautopsy--lyart.vercel.app-0b1120?style=for-the-badge" alt="Try it live" /></a>
<img src="https://img.shields.io/badge/Next.js-16-black?style=for-the-badge&logo=next.js" alt="Next.js 16" />
<img src="https://img.shields.io/badge/AI-Groq_gpt--oss-f59e0b?style=for-the-badge" alt="AI: Groq gpt-oss" />
<img src="https://img.shields.io/badge/License-MIT-22c55e?style=for-the-badge" alt="MIT License" />

<a href="https://codeautopsy-lyart.vercel.app/analyze?repo=Sidhant0707/codeautopsy">
  <img src="https://codeautopsy-lyart.vercel.app/api/badge?repo=Sidhant0707/codeautopsy&v=1" alt="CodeAutopsy health score" />
</a>

**[Quick start](#-quick-start-5-minutes)** · **[Features](#-features-and-how-to-use-them)** · **[Configuration](#-configuration)** · **[Troubleshooting](#-troubleshooting)** · **[Contributing](#-contributing)**

</div>

---

## 📖 What is CodeAutopsy?

Opening a large, unfamiliar codebase usually means hours of clicking through files before you know where anything is. Reviewing a pull request without knowing what depends on the changed files is a guess.

CodeAutopsy fixes both! Paste a GitHub URL (or upload a `.zip`) and within seconds you get:

- a **map** of how every file depends on every other file,
- the **risky spots**: files that would break many others, import cycles, dead code,
- a **plain-English guide** to the repo, written by AI from the most important files,
- the **blast radius** of any pull request, and
- a **live run** of the app in a sandbox, where you can click a button and watch the call travel through the code.

### How the pieces fit together

<img src="./docs/assets/architecture.svg" alt="Architecture: the web app, CLI and GitHub webhooks call Next.js API routes on Vercel, which use GitHub, Groq, Supabase, Upstash Redis, E2B and Gemini" width="100%" />

### This is not an AI wrapper

Most "AI code analysis" tools paste the repo into an LLM and hope for the best. CodeAutopsy does the hard part with ordinary algorithms first, and only then asks the AI to explain the result.

<img src="./docs/assets/pipeline.svg" alt="The four analysis layers: repo parser, static analysis, structured AI, infrastructure" width="100%" />

| Layer                  | What it does                                                                                                                                                                                                                                                                                         | Where in the code                                                      |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| **1. Repo parser**     | Downloads the repo at its latest commit in one tarball request (falls back to per-file fetches). Skips `node_modules`, build output, lock files and binaries. Detects entry points from framework conventions (Next.js, Remix, SvelteKit, Python) and `package.json`.                                | `lib/fetcher.ts`, `lib/file-filter.ts`, `lib/entry-points.ts`          |
| **2. Static analysis** | Extracts static imports, dynamic `import()`, `require()` and Python imports. Resolves `tsconfig`/`jsconfig` path aliases (including `extends` and monorepo packages). Runs **Tarjan** (articulation points, cycles), **Brandes** (betweenness centrality) and **PageRank** on the graph. No AI here. | `lib/dependency-graph.ts`, `lib/resolve-aliases.ts`, `lib/algorithms/` |
| **3. Structured AI**   | Sends only the top-ranked files to the LLM, so nothing gets "lost in the middle". The answer must match a typed JSON schema. PR diffs are scanned for secrets locally first, and if any are found the risk is forced to HIGH whatever the AI says.                                                   | `lib/cerebras.ts` (Groq client), `lib/ai/groq.ts`                      |
| **4. Infrastructure**  | Caches results in Supabase keyed by `repo + commit SHA + analysis version`, so a second look is instant. Upstash Redis enforces daily limits.                                                                                                                                                        | `lib/analysis-cache.ts`, `lib/ratelimit.ts`                            |

---

## 🧭 Features and how to use them

Every analysis opens on the **Analyze** page, which has seven tabs. The sections below explain each one and how to use it.

### 1. Analyze a repository

**What it does:** runs the full pipeline above on a public GitHub repo (or a private one, see [Private repos](#9-private-repositories)), or on a `.zip` of your own code.

**How to use it:**

1. Open the home page.
2. Paste a repo URL such as `https://github.com/facebook/react` into the box and press **Enter**.
3. Wait a few seconds while the loading screen shows each stage.
4. You land on `/analyze?repo=owner/name` with the tabs below.

To analyze code that isn't on GitHub, drop a **`.zip`** onto the upload area instead. It is unpacked in your browser.

> **Daily limits:** 3 analyses a day signed out, 10 signed in, and 100 on the Specialist plan.

### 2. Read Docs

**What it does:** an AI-written onboarding guide covering what the project does, its main entry points, how the key files relate, and where to start reading. It also shows the repo's health score and grade.

**How to use it:**

1. Open the **Read Docs** tab (it is the default).
2. Read the overview from top to bottom.
3. Use **Export** to download the report as Markdown, or **Share** to copy a link.

### 3. Blueprint Map

**What it does:** an interactive picture of the codebase, in four views:

| View                 | Shows                                                                | Good for                                   |
| -------------------- | -------------------------------------------------------------------- | ------------------------------------------ |
| **System Design**    | deterministic LLD (`classDiagram`) and HLD (`flowchart LR`) diagrams | understanding layers, modules, and symbols |
| **Dependency Flow**  | files as nodes, imports as arrows _(default)_                        | seeing what depends on what                |
| **Folder Structure** | the directory tree                                                   | finding your way around                    |
| **Codebase Weight**  | a treemap sized by file size                                         | spotting huge files                        |

**How to use it:**

1. Open the **Blueprint Map** tab and pick a view at the top (**Dependency Flow** opens by default).
2. In **System Design**, inspect the **Low-Level Design (LLD)** card (core modules grouped by runtime, public-first symbols with `+`/`-` visibility, dashed dependency arrows, and a truncation manifest) and the **High-Level Design (HLD)** card (runtime islands, pure single-stack layers, and statically verified cross-layer import edges — generated instantly with zero AI calls). Use **Mermaid** / **Copy** to view or export the raw diagram source.
3. In **Dependency Flow**, scroll to zoom and drag to pan.
4. In the risk and insight panels, click an item to highlight it on the graph.

### 4. Risk Radar

**What it does:** lists structural risks found by graph algorithms:

- **Articulation points:** files that, if broken, split the codebase in two.
- **Bridge edges:** single imports that hold two parts of the app together.
- **Circular dependencies:** import cycles.
- **Orphaned code:** files nothing imports.

**How to use it:**

1. Open the **Risk Radar** tab.
2. Start with the items marked most severe.
3. Signed-in Specialist users can press **Generate test** on a risky file to get a starter unit test for it.

### 5. Arch Insights

**What it does:** ranks files by how much the architecture depends on them, using PageRank and betweenness centrality, and shows how stable each module is (how much it depends on others versus how much others depend on it).

**How to use it:** open the **Arch Insights** tab and read the top of the list. Those are the files to understand first and to change with the most care.

### 6. Diagnostic Engine (Code Doctor)

**What it does:** two things in one tab.

- **Static checks** from a control-flow graph: unreachable code after `return`/`throw`, `async` functions with `await` but no `try/catch`, and `while(true)` loops with no `break`.
- **Code Doctor:** paste a stack trace or error message and it finds the files involved, follows their imports and explains the likely cause.

**How to use Code Doctor:**

1. Open the **Diagnostic Engine** tab.
2. Paste the error, for example `TypeError: Cannot read properties of undefined…`.
3. Press analyze. You get the suspect files, a highlighted diagram of the path, and fix suggestions.
4. Rate the answer with 👍 / 👎 so it improves.

> Code Doctor allows 3 debug runs a day.

### 7. PR Impact

**What it does:** predicts what a pull request can break before you merge it: the files that import the changed files (up to 3 levels deep), the pages and API routes they reach, and any secrets in the added lines.

**How to use it:**

1. Open the **PR Impact** tab, or go to `/pr-scan`.
2. Paste a PR URL such as `https://github.com/owner/repo/pull/1`.
3. Read the blast radius list and the risk level.

Want this on every PR automatically? See the [GitHub App](#9-private-repositories).

<img src="./docs/assets/pr-flow.svg" alt="Pull request flow: PR opened, webhook, import graph, secret scan, one comment updated in place" width="100%" />

### 8. Live X-ray

**What it does:** builds the repo in a private cloud sandbox and opens the running app inside CodeAutopsy. Click something in the app and a 3D replay shows the path the click took: the component, the handler, every function it called (with real arguments and return values), the request, the server route and the database queries.

<img src="./docs/assets/live-xray.svg" alt="Live X-ray: a click on Add todo travels through onClick, addTodo, POST /todos, the route handler and an INSERT query" width="100%" />

**How to use it:**

1. Open the **Live X-ray** tab and press **Run this repo**. Installing and starting the app takes a minute or two.
2. Use the app in the embedded browser window.
3. Watch each click appear in the feed, then open it to replay it in 3D.
4. Switch on **Inspect** and hover an element to see which file renders it.
5. If the app needs API keys, open **Settings**, paste values, and the app restarts with them. Values stay in the sandbox's memory only and are gone when it stops.
6. Press **Stop** when done. Sandboxes also stop when you leave the page or go idle.

No account for it? **Watch a recorded demo** plays a saved session.

**Supported:** Next.js, Vite (React; in Vue and Svelte only the `.js`/`.ts` code is traced), Astro and Nuxt (their `.js`/`.ts` code, in the browser and on the server), Create React App, and Node servers (Express, Fastify, Koa, Hono, NestJS, Hapi…) in JS or TS, with npm, pnpm, yarn (1 and 2+) or bun. Git submodules are fetched at the commit the repo pins. In monorepos, the repo's own packages that the app imports are built first. Apps run on the Node version the repo asks for (18 to 26). Postgres, MySQL, Redis and MongoDB queries are recognised.

### 9. Private repositories

**What it does:** reads private repos through the **CodeAutopsy GitHub App**, which gets read-only access to only the repos you choose. The same app posts the blast-radius comment on pull requests.

**How to use it:**

1. Sign in and upgrade to **Specialist**.
2. Install the GitHub App on the repos you want (the app prompts you with a link).
3. Analyze the private repo's URL as usual.

### 10. Repo Chat

**What it does:** ask questions about the analyzed repo in plain English ("Where is auth handled?"). It retrieves the relevant files with embeddings and answers from them.

**How to use it:** open the chat panel on the Analyze page, type a question and press **Enter**. Signed-out visitors get 10 messages a day.

### 11. Dashboard and history

**What it does:** `/dashboard` lists the repos you've analyzed, sortable by latest or most analyzed. `/history` shows past runs.

**How to use it:** sign in, then open **Dashboard** from the header. Click a repo to reopen its cached analysis.

### 12. Health badge for your README

**What it does:** a live badge showing your repo's health grade, linking to its analysis.

**How to use it:** analyze your repo, open the badge panel, choose **Markdown** or **HTML**, copy it into your README. The Markdown looks like this:

```markdown
[![CodeAutopsy Health](https://codeautopsy-lyart.vercel.app/api/badge?repo=OWNER/REPO)](https://codeautopsy-lyart.vercel.app/analyze?repo=OWNER/REPO)
```

### 13. CLI

**What it does:** runs an analysis from your terminal, with no cloning.

**How to use it:**

```bash
npm install -g codeautopsy-cli
codeautopsy analyze https://github.com/facebook/react
```

Without a key you get 3 runs a day per IP. With an API key it's 30 an hour:

```bash
export CODEAUTOPSY_API_KEY=cak_your_key_here
```

### 14. REST API

**What it does:** the same analysis over HTTP, for scripts and CI.

**How to use it:**

1. While signed in, create a key with `POST /api/keys` (optional body: `{"label": "CI"}`). The key is shown once, so copy it. There is no page for this yet.
2. Call the API:

```bash
curl -X POST https://codeautopsy-lyart.vercel.app/api/v1/analyze \
  -H "Authorization: Bearer cak_your_key_here" \
  -H "Content-Type: application/json" \
  -d '{"repoUrl": "https://github.com/facebook/react"}'
```

Responses include `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset` headers.

### 15. GitHub Action (auto-updating architecture map)

**What it does:** keeps an architecture map in your README up to date on every push.

**How to use it:**

1. Add these two markers where the map should go in your README:

   ```html
   <!-- CODEAUTOPSY_MAP_START -->
   <!-- CODEAUTOPSY_MAP_END -->
   ```

2. Add `.github/workflows/codeautopsy.yml`:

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
         - uses: Sidhant0707/codeautopsy-action@v1.0.0
           with:
             github_token: ${{ secrets.GITHUB_TOKEN }}
   ```

3. Push. The map appears between the markers.

### Plans at a glance

|                         | Signed out | Free account | Specialist ($2/mo) |
| ----------------------- | :--------: | :----------: | :----------------: |
| Analyses per day        |     3      |      10      |        100         |
| Private repos           |     –      |      –       |         ✅         |
| Test generation         |     –      |      –       |         ✅         |
| Live X-ray runs per day |     –      |      1       |         10         |

---

## 🚀 Quick start (5 minutes)

**You need:** Node.js 20 or later, npm, and free accounts on [Groq](https://console.groq.com), [Supabase](https://supabase.com) and [Upstash](https://upstash.com), plus a GitHub personal access token.

```bash
git clone https://github.com/Sidhant0707/codeautopsy.git
cd codeautopsy
npm install
```

Create `.env.local` in the project root. This is the **smallest one that works** for public repo analysis:

```env
GITHUB_TOKEN=ghp_...                     # personal access token, no scopes needed for public repos
GROQ_API_KEY=gsk_...
USE_CEREBRAS_FOR_ANALYSIS=true           # must be "true": turns on AI analysis (it uses Groq, the name is historical)
NEXT_PUBLIC_SUPABASE_URL=https://xxxx.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=eyJ...
SUPABASE_SERVICE_KEY=eyJ...
UPSTASH_REDIS_REST_URL=https://xxxx.upstash.io
UPSTASH_REDIS_REST_TOKEN=...
```

Then start it and open http://localhost:3000:

```bash
npm run dev
```

> `npm run dev` first bundles the Live X-ray runner (`live-runner/build.mjs`). That is expected and takes a few seconds.

### Database tables

The app expects these Supabase tables. There are no migration files in the repo yet, so create them in the Supabase SQL editor:

| Table                              | Used for                     |
| ---------------------------------- | ---------------------------- |
| `analyses`                         | cached analysis results      |
| `profiles`                         | user plan (`plan_tier`)      |
| `subscriptions`                    | payment subscriptions        |
| `api_keys`                         | hashed REST API keys         |
| `ai_usage`                         | AI usage tracking            |
| `pr_analyses`                      | PR Impact results            |
| `debug_analyses`, `debug_feedback` | Code Doctor runs and ratings |
| `codebase_embeddings`              | Repo Chat embeddings         |
| `razorpay_event_log`               | processed payment webhooks   |

---

## ⚙️ Configuration

All environment variables the code reads, grouped by feature. Only the **Core** group is needed to run locally.

<details open>
<summary><b>Core (required)</b></summary>

| Variable                                                    | What it's for                                              |
| ----------------------------------------------------------- | ---------------------------------------------------------- |
| `GITHUB_TOKEN`                                              | GitHub API reads for public repos                          |
| `GITHUB_FALLBACK_TOKEN`                                     | optional second token, used when the first one is rejected |
| `GROQ_API_KEY`                                              | AI analysis, chat, Code Doctor                             |
| `USE_CEREBRAS_FOR_ANALYSIS`                                 | set to `true` to enable AI analysis                        |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase client and auth                                   |
| `SUPABASE_SERVICE_KEY`                                      | server-side writes (cache, webhooks)                       |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`        | rate limiting                                              |

</details>

<details>
<summary><b>AI models and chat</b></summary>

| Variable                       | Default                             | What it's for                                                                                        |
| ------------------------------ | ----------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `GROQ_MODEL_PRIMARY`           | `openai/gpt-oss-120b`               | main analysis model                                                                                  |
| `GROQ_MODEL_FAST`              | `openai/gpt-oss-20b`                | fast model (chat on free plan)                                                                       |
| `GEMINI_API_KEY`               | –                                   | embeddings for Repo Chat                                                                             |
| `INGEST_URL`, `INGEST_API_KEY` | `http://localhost:3000/api/ingest`  | optional LLM tracing with `0xtrace`                                                                  |
| `AI_TICKET_SECRET`             | derived from `SUPABASE_SERVICE_KEY` | signs the pass each autopsy gives its AI summary, so `/api/ai` only answers for a repo just analysed |

</details>

<details>
<summary><b>GitHub App (private repos and PR comments)</b></summary>

| Variable                      | What it's for                                                                                      |
| ----------------------------- | -------------------------------------------------------------------------------------------------- |
| `GITHUB_APP_ID`               | the app's ID                                                                                       |
| `GITHUB_APP_PRIVATE_KEY`      | the whole `.pem` file (real newlines or `\n` both work)                                            |
| `GITHUB_APP_WEBHOOK_SECRET`   | verifies webhooks (`GITHUB_WEBHOOK_SECRET` also accepted)                                          |
| `NEXT_PUBLIC_GITHUB_APP_SLUG` | from `https://github.com/apps/<slug>`                                                              |
| `NEXT_PUBLIC_SITE_URL`        | base URL used in PR comment links                                                                  |
| `STORE_PRIVATE_ANALYSES`      | `true` to cache private analyses too. Only enable after checking row-level security on `analyses`. |

**Setting up the app (once, free):**

1. GitHub → **Settings → Developer settings → GitHub Apps → New GitHub App**.
2. Homepage URL: your site. Webhook URL: `https://<your-site>/api/webhooks/github`. Webhook secret: `openssl rand -hex 32`.
3. Repository permissions: **Contents** read-only, **Metadata** read-only, **Pull requests** read and write.
4. Subscribe to the **Pull request** event. Allow installs on **Any account**.
5. Create it, then **Generate a private key**.
6. Set the variables above and redeploy. Users install from `https://github.com/apps/<slug>/installations/new`.

</details>

<details>
<summary><b>Live X-ray (E2B sandboxes)</b></summary>

| Variable                              | Default            | What it's for                                                                    |
| ------------------------------------- | ------------------ | -------------------------------------------------------------------------------- |
| `E2B_API_KEY`                         | –                  | turns on Live X-ray                                                              |
| `LIVE_PROVIDER`                       | E2B                | `none` turns it off; `local` runs on your machine (dev only, trusted repos only) |
| `LIVE_E2B_TEMPLATE`                   | `codeautopsy-live` | sandbox image name                                                               |
| `LIVE_E2B_CPUS`, `LIVE_E2B_MEMORY_MB` | `2`, `4096`        | template size for `npm run live:template`                                        |
| `LIVE_RUNS_PER_DAY_FREE`              | `1`                | runs per free user per day (`0` = Specialist only)                               |
| `LIVE_RUNS_PER_DAY_PRO`               | `10`               | runs per Specialist user per day                                                 |
| `LIVE_RUNS_PER_DAY_FREE_TOTAL`        | `100`              | site-wide cap on free runs, to limit spend                                       |
| `LIVE_MAX_SESSION_MS_FREE` / `_PRO`   | 10 min / 30 min    | session length cap                                                               |
| `LIVE_IDLE_TIMEOUT_MS`                | 10 min             | stop when the page stops checking in                                             |

**Setup:** create a free E2B account, put `E2B_API_KEY` in `.env.local`, run `npm run live:template` once to build the image, then add the key to your host and redeploy. E2B bills per second while a sandbox runs.

**Checking how many repos boot:** `npm run live:bench -- --e2b` runs the runner on about 40 public repos of different kinds and reports, for each, whether it installed, started, served a working page and sent traces, with the reason when it didn't. Run it after changing `live-runner/src` to see the effect.

**Security:** GitHub tokens never enter the sandbox, `.env` files are never served as source, the app runs in a sandboxed iframe, and every request to the event stream needs the session's token.

</details>

<details>
<summary><b>Payments and admin</b></summary>

| Variable                                             | What it's for                    |
| ---------------------------------------------------- | -------------------------------- |
| `NEXT_PUBLIC_RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | Razorpay checkout                |
| `RAZORPAY_PLAN_ID`                                   | the Specialist subscription plan |
| `RAZORPAY_WEBHOOK_SECRET`                            | verifies Razorpay webhooks       |
| `LEMONSQUEEZY_WEBHOOK_SECRET`                        | verifies Lemon Squeezy webhooks  |
| `AUTHOR_EMAIL`                                       | this account skips rate limits   |

</details>

---

## 🗂️ Project structure

```text
app/                  Next.js App Router pages and API routes
  analyze/            the main analysis page
  api/analyze/        full analysis pipeline (web)
  api/v1/analyze/     public REST API (API keys)
  api/analyze-pr/     PR Impact
  api/debug/analyze/  Code Doctor
  api/chat/           Repo Chat
  api/live/           Live X-ray start / status
  api/webhooks/       GitHub, Razorpay, Lemon Squeezy
components/           React UI (analyze tabs, live, debug, landing…)
hooks/                client hooks for the analyze page
lib/
  algorithms/         PageRank, betweenness, cycles, dead code…
  pipeline/           the AST analysis pipeline
  github/             GitHub App, PR fetch, blast radius
  live/               Live X-ray sandbox orchestration
  debug/              stack-trace parsing and traversal
live-runner/          code that runs inside the sandbox (bundled to public/live-runner)
cli/                  the codeautopsy-cli package
scripts/live/         builds the E2B sandbox template
```

## 🧰 Scripts

| Command                       | What it does                                                                                                                                                                                                                                                                                          |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`                 | start the dev server (bundles the live runner first)                                                                                                                                                                                                                                                  |
| `npm run build` / `npm start` | production build and serve (also writes the sitemap)                                                                                                                                                                                                                                                  |
| `npm run lint`                | ESLint                                                                                                                                                                                                                                                                                                |
| `npm run live:build`          | bundle `live-runner/src` into `public/live-runner/`                                                                                                                                                                                                                                                   |
| `npm run live:test`           | test the Live X-ray instrumentation                                                                                                                                                                                                                                                                   |
| `npm run live:template`       | build the E2B sandbox image                                                                                                                                                                                                                                                                           |
| `npm run live:bench -- --e2b` | boot benchmark: runs Live X-ray on the public repos in `scripts/live/bench-repos.json` (one E2B sandbox each, about $1–2 a run) and writes a table of which ones start, work and get traced. `--local` runs them on this machine instead (Linux only, like the sandbox); `--only owner/repo` runs one |

Husky and lint-staged run ESLint and Prettier on staged files when you commit.

---

## 🩺 Troubleshooting

| Symptom                                                     | Likely cause and fix                                                                   |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| "Cerebras analysis is disabled"                             | set `USE_CEREBRAS_FOR_ANALYSIS=true`                                                   |
| GitHub 401 / 403 errors                                     | `GITHUB_TOKEN` is missing or expired. Add a working one, or a `GITHUB_FALLBACK_TOKEN`. |
| Rate limited after 3 runs locally                           | you're signed out. Sign in, or set `AUTHOR_EMAIL` to your account's email.             |
| Analysis fails with `TOO_MANY_FILES` or `PAYLOAD_TOO_LARGE` | the repo is too big for one run. Try a smaller repo.                                   |
| Repo Chat says it has no context                            | `GEMINI_API_KEY` is missing, or the `codebase_embeddings` table doesn't exist          |
| Live X-ray never starts                                     | `E2B_API_KEY` is missing, the daily run budget is used up, or `LIVE_PROVIDER=none`     |
| Private repo says "not found"                               | the GitHub App isn't installed on that repo, or your plan isn't Specialist             |

---

## 🛠️ Tech stack

| Layer         | Technology                                                       |
| ------------- | ---------------------------------------------------------------- |
| Frontend      | Next.js 16 (App Router), React 19, Tailwind CSS 4, Framer Motion |
| Graphs        | React Flow, D3 (force, hierarchy), dagre, Mermaid                |
| 3D replay     | three.js, React Three Fiber, drei                                |
| AI            | Groq (`gpt-oss-120b`, `gpt-oss-20b`), Gemini embeddings          |
| Data and auth | Supabase (Postgres), GitHub REST API                             |
| Rate limiting | Upstash Redis                                                    |
| Sandboxes     | E2B                                                              |
| Payments      | Razorpay, Lemon Squeezy                                          |
| Hosting       | Vercel                                                           |

---

## 🤝 Contributing

Areas where help is most welcome:

- more languages in the static analysis engine
- more graph algorithms
- new LLM providers
- improvements to the visualisations

1. Fork the repo and create a branch: `git checkout -b feat/my-change`.
2. Make your change and run `npm run lint`.
3. Open a pull request describing what changed and why.

---

## 📄 License

MIT. See [`LICENSE`](./LICENSE).

---

<div align="center">

Built by [Sidhant Kumar](https://github.com/Sidhant0707) · [LinkedIn](https://linkedin.com/in/sidhant07) · [Live demo](https://codeautopsy-lyart.vercel.app)

</div>
