import {
  Activity,
  FolderGit2,
  GitPullRequest,
  Layers,
  MessageSquareCode,
  Radar,
  ShieldAlert,
  GitBranch,
  Cpu,
  Compass,
  Bug,
  BookOpen,
} from "lucide-react";

export const capabilities = [
  {
    icon: Layers,
    label: "Architecture",
    title: "Blueprint Map",
    subtitle: "Explore the architecture",
    description:
      "Navigate interactive dependency graphs, folder structure, and file-size treemaps to see how modules connect before touching the code.",
  },
  {
    icon: Radar,
    label: "Runtime",
    title: "Live X-ray",
    subtitle: "Run the app. Follow the execution.",
    description:
      "Boot supported GitHub repositories in a sandbox, interact with the running app, inspect source lines, and replay calls in 3D. Requires sign-in and sandbox availability; excludes uploaded ZIPs.",
  },
  {
    icon: GitPullRequest,
    label: "Review",
    title: "PR Impact",
    subtitle: "See what a change could affect",
    description:
      "Inspect pull request diffs, changed files, secret-pattern alerts, and downstream modules that could be affected. Available on Specialist.",
  },
  {
    icon: Activity,
    label: "Diagnostics",
    title: "Diagnostic Engine",
    subtitle: "Trace errors back to their source",
    description:
      "Paste a stack trace to traverse from the failing line through connected modules, review likely causes, and explore suggested fixes.",
  },
  {
    icon: ShieldAlert,
    label: "Stability",
    title: "Risk Radar & Arch Insights",
    subtitle: "Find fragile dependencies",
    description:
      "Surface critical articulation points, dependency bridges, and coverage gaps—with stability and dead-code insights unlocked on Specialist.",
  },
  {
    icon: MessageSquareCode,
    label: "Context",
    title: "Repo Chat & Read Docs",
    subtitle: "Ask questions about the codebase",
    description:
      "Read structured architecture notes and onboarding guides, or ask repository-aware questions grounded in relevant source files.",
  },
] as const;

export const workflow = [
  {
    icon: FolderGit2,
    title: "Provide a repository",
    text: "Paste a public GitHub URL or select a local ZIP (up to 50 MB, up to 40 filtered source files). Private repos work on Specialist via the GitHub App.",
  },
  {
    icon: GitBranch,
    title: "Build the dependency model",
    text: "Deterministic static analysis parses structure, imports, entry points, cycles, and critical bridge files before any AI step runs.",
  },
  {
    icon: Cpu,
    title: "Generate architecture and risk insights",
    text: "Groq-hosted GPT-OSS models produce explanations, execution summaries, and onboarding notes alongside static health grades.",
  },
  {
    icon: Compass,
    title: "Explore, investigate and act",
    text: "Inspect the Blueprint Map, review PRs, run error diagnostics, ask Repo Chat, or start an optional Live X-ray sandbox on supported repos.",
  },
] as const;

export const roleCards = [
  {
    icon: BookOpen,
    title: "Understand an unfamiliar repository",
    text: "Find entry points, core modules, and architectural boundaries quickly—whether scouting open source, reviewing a starter, or studying a real system.",
  },
  {
    icon: Compass,
    title: "Onboard into an existing project",
    text: "Get a structured first read with dependency graphs, onboarding notes, and source-grounded chat instead of piecing folders together manually.",
  },
  {
    icon: GitPullRequest,
    title: "Review PRs and plan refactors",
    text: "Check fragile bridge files, secret-pattern alerts in diffs, and downstream modules a change could affect before approving or restructuring.",
  },
  {
    icon: Bug,
    title: "Debug behavior and trace errors",
    text: "Follow stack traces back to likely causes in source—or run supported GitHub repos in Live X-ray to trace interactions through client and server.",
  },
] as const;

export const pricingPlans = [
  {
    name: "Intern",
    price: "$0",
    period: "/forever",
    description: "For exploring public repositories, local ZIPs, and architecture maps.",
    features: [
      "5 autopsies / day signed in (3 without signing in)",
      "GPT-OSS models on Groq (fast chat tier)",
      "Blueprint Map, Read Docs & Critical Files",
      "Diagnostic Engine (up to 3 / day) & Repo Chat",
      "Markdown report exports",
      "Live X-ray allowance when enabled (sign-in required)",
    ],
    cta: "Get Started",
    isPrimary: false,
    status: "active",
    href: "/",
  },
  {
    name: "Specialist",
    price: "$2",
    period: "/mo",
    description: "For engineers working with private repositories, PR reviews, and daily codebases.",
    features: [
      "100 autopsies / day",
      "Private repositories (via GitHub App)",
      "PR Impact, Stability & Dead Code insights",
      "Primary model routing & larger Repo Chat context",
      "Higher Live X-ray allowance & longer sessions",
    ],
    cta: "Upgrade to Specialist",
    isPrimary: true,
    status: "active",
    badge: "Early Access",
    href: "/pricing",
  },
  {
    name: "Chief Surgeon",
    price: "Custom",
    period: "/team",
    description: "For teams with deeper security, SSO, and workflow needs.",
    features: [
      "Unlimited analysis",
      "Team collaboration",
      "Custom AI models",
      "Workflow integrations",
    ],
    cta: "Waitlist",
    isPrimary: false,
    status: "coming-soon",
    badge: "Coming Soon",
    href: "#",
  },
] as const;
