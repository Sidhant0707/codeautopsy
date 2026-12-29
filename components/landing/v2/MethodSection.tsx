import SectionTag from "./SectionTag";

const LAYERS = [
  {
    step: "01",
    title: "Repo parser",
    body: "One tarball at the latest commit, with a per-file fallback. node_modules, builds, lock files and binaries never make it in. Entry points are detected from framework conventions.",
    chips: ["tarball fetch", "50 MB zip", "entry points"],
  },
  {
    step: "02",
    title: "Static analysis",
    body: "Static imports, dynamic import(), require() and Python imports. tsconfig paths and monorepo aliases get resolved. Then real graph algorithms run on the result.",
    chips: ["Tarjan SCC", "Brandes", "PageRank"],
  },
  {
    step: "03",
    title: "Structured AI",
    body: "Only the highest-signal files reach the model, with the graph findings as context and a fixed output shape. It writes the guide; it does not invent topology.",
    chips: ["Groq gpt-oss", "JSON schema", "cached"],
  },
  {
    step: "04",
    title: "Infrastructure",
    body: "Cached in Supabase, rate-limited with Upstash, runnable in an E2B sandbox, and available from a CLI, a GitHub Action, webhooks and a README badge.",
    chips: ["Supabase", "Upstash", "E2B"],
  },
];

export default function MethodSection() {
  return (
    <section
      id="method"
      className="relative scroll-mt-20 overflow-hidden border-b border-ink bg-ink py-20 text-paper sm:py-28"
    >
      <div
        aria-hidden
        className="atlas-grid-light pointer-events-none absolute inset-0 opacity-60"
      />
      <div className="relative mx-auto max-w-7xl px-5 sm:px-8">
        <div className="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <SectionTag figure="Fig. 03" light>
              The pipeline
            </SectionTag>
            <h2 className="mt-5 max-w-2xl text-balance text-4xl font-bold tracking-[-0.025em] text-paper sm:text-5xl">
              Algorithms first. The model only explains.
            </h2>
          </div>
          <p className="max-w-md text-pretty text-base leading-relaxed text-paper/70">
            Most &ldquo;AI code analysis&rdquo; pastes the repo into an LLM and
            hopes. CodeAutopsy does the hard part with ordinary graph theory
            first, then asks the model to narrate what it found.
          </p>
        </div>

        <ol className="mt-14 grid gap-10 sm:grid-cols-2 lg:grid-cols-4 lg:gap-8">
          {LAYERS.map((layer) => (
            <li
              key={layer.step}
              className="relative border-t border-paper/25 pt-6"
            >
              <span
                aria-hidden
                className="absolute -top-[3px] left-0 size-1.5 rounded-full bg-signal"
              />
              <span className="font-atlas-mono text-[11px] uppercase tracking-[0.18em] text-signal">
                Layer {layer.step}
              </span>
              <h3 className="mt-3 text-xl font-bold tracking-[-0.01em] text-paper">
                {layer.title}
              </h3>
              <p className="mt-3 text-sm leading-relaxed text-paper/70">
                {layer.body}
              </p>
              <ul className="mt-5 flex flex-wrap gap-2">
                {layer.chips.map((chip) => (
                  <li
                    key={chip}
                    className="rounded-[3px] border border-paper/20 px-2 py-1 font-atlas-mono text-[11px] text-paper/80"
                  >
                    {chip}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>

        <div className="mt-14 flex flex-col gap-2 border-t border-paper/15 pt-6 font-atlas-mono text-[11px] uppercase tracking-[0.16em] text-paper/60 sm:flex-row sm:items-center sm:justify-between">
          <span className="inline-flex items-center gap-2">
            <span
              aria-hidden
              className="size-1.5 rounded-full bg-signal"
            />
            Layers 01–02 contain no AI
          </span>
          <span>Tarjan · Brandes · PageRank — deterministic</span>
        </div>
      </div>
    </section>
  );
}
