'use client';

import React from 'react';
import Link from 'next/link';
import { motion } from 'framer-motion';
import { FaProjectDiagram, FaBrain, FaDatabase, FaCodeBranch, FaBolt, FaShieldAlt, FaBug, FaTerminal } from 'react-icons/fa';

const EXPO_OUT: [number, number, number, number] = [0.16, 1, 0.3, 1];

const fadeUp = {
  hidden: { opacity: 0, y: 20 },
  show: { opacity: 1, y: 0, transition: { duration: 0.6, ease: EXPO_OUT } },
};

export default function FeaturesPage() {
  const coreFeatures = [
    {
      icon: FaBrain,
      title: "Architecture Analysis & Repo Chat",
      status: "Live",
      desc: "Powered by Groq-hosted GPT-OSS models (gpt-oss-120b / gpt-oss-20b) paired with deterministic AST parsing. Generates architecture summaries, onboarding guides, and source-grounded repository Q&A."
    },
    {
      icon: FaProjectDiagram,
      title: "Blueprint Map",
      status: "Live",
      desc: "Interactive dependency graphs, directory tree navigation, and codebase weight treemaps that help you explore module relationships and entry points."
    },
    {
      icon: FaBolt,
      title: "Live X-ray Sandbox",
      status: "Live (Beta)",
      desc: "Runs supported GitHub repositories in an isolated E2B sandbox so you can interact with the app, inspect source lines, and replay traced calls in 3D. Requires sign-in and sandbox availability; excludes uploaded ZIPs."
    },
    {
      icon: FaBug,
      title: "Diagnostic Engine",
      status: "Live",
      desc: "Paste stack traces to traverse from failing lines through connected modules, review likely causes, and explore suggested fixes."
    },
    {
      icon: FaShieldAlt,
      title: "PR Impact, Risk Radar & Private Repos",
      status: "Live",
      desc: "Critical-file articulation points and coverage signals are built in. Specialist unlocks private repositories via the CodeAutopsy GitHub App, PR Impact reviews with secret-pattern scanning, and Stability / Dead Code views."
    },
    {
      icon: FaTerminal,
      title: "CLI, REST API & GitHub Webhooks",
      status: "Live",
      desc: "Analyze public repos from the terminal with `codeautopsy-cli analyze <url>`, integrate via `POST /api/v1/analyze` (optional API key), and trigger automated PR scans through GitHub App webhooks."
    },
    {
      icon: FaDatabase,
      title: "Supabase Caching & History",
      status: "Live",
      desc: "Commit-keyed analysis caching avoids redundant runs and lets signed-in users revisit saved analyses and share public report links."
    },
    {
      icon: FaCodeBranch,
      title: "AST Dependency & Secret Filtering",
      status: "Live",
      desc: "Deterministic graph building scores files and identifies dependency bridges, while local ZIP uploads exclude common artifact folders and secret-bearing files before sending up to 40 prioritized source files."
    }
  ];

  const upcomingFeatures = [
    { icon: FaBolt, title: "Team Collaboration", text: "Shared workspaces and organization-level review workflows planned for the Chief Surgeon tier." },
    { icon: FaShieldAlt, title: "Custom Models & Integrations", text: "Configurable model routing and expanded CI/workflow integrations for engineering teams." }
  ];

  return (
    <div className="min-h-screen bg-[#0e0e0e] text-slate-300 py-24 px-6 relative overflow-hidden">
      
      <div className="absolute top-0 right-0 w-[500px] h-[500px] bg-white/[0.01] blur-[150px] rounded-full pointer-events-none" />

      <div className="max-w-5xl mx-auto relative z-10">
        <motion.div initial="hidden" animate="show" variants={fadeUp} className="mb-20">
          <Link href="/" className="text-slate-500 hover:text-white text-xs font-bold uppercase tracking-widest transition-colors">
            ← Back to Home
          </Link>
          <h1 className="text-5xl md:text-7xl font-bold text-white mt-8 mb-6 tracking-tighter italic uppercase">
            The Anatomy <br />Of Code.
          </h1>
          <p className="text-slate-400 text-lg max-w-2xl leading-relaxed">
            We don&apos;t just read repositories; we dissect them. CodeAutopsy combines heuristic static analysis with state-of-the-art LLMs to map, score, and explain complex software architectures.
          </p>
        </motion.div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-24">
          {coreFeatures.map((box, i) => (
            <motion.div 
              key={i}
              variants={fadeUp}
              className="glass-card p-8 rounded-2xl border border-white/5 opacity-60 hover:opacity-100 transition-opacity"
            >
              <div className="flex justify-between items-start mb-6">
                <box.icon className="text-white text-2xl" />
                <span className="text-[9px] font-black uppercase tracking-widest text-slate-400 bg-white/5 px-2 py-1 rounded">
                  {box.status}
                </span>
              </div>
              <h3 className="text-xl font-bold text-white mb-3">{box.title}</h3>
              <p className="text-sm text-slate-500 leading-relaxed">
                {box.desc}
              </p>
            </motion.div>
          ))}
        </div>

        <motion.div variants={fadeUp} className="mb-24">
          <h2 className="text-2xl font-bold text-white mb-8 uppercase tracking-tighter italic border-b border-white/5 pb-4">
            In The Pipeline
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
            {upcomingFeatures.map((feat, i) => (
              <div key={i} className="p-6 rounded-2xl bg-white/[0.02] border border-white/5">
                <feat.icon className="text-slate-500 mb-4 text-xl" />
                <h4 className="text-white font-bold mb-2">{feat.title}</h4>
                <p className="text-sm text-slate-500">{feat.text}</p>
              </div>
            ))}
          </div>
        </motion.div>

        <motion.div 
          variants={fadeUp} 
          className="p-12 rounded-3xl bg-gradient-to-br from-[#141414] to-transparent border border-white/5 text-center"
        >
          <h3 className="text-2xl font-bold text-white mb-4 italic tracking-tighter">Ready to operate?</h3>
          <p className="text-slate-500 text-sm mb-8 max-w-md mx-auto">
            Stop reading documentation. Start dissecting architecture. Drop a repository link into the engine and see it for yourself.
          </p>
          <Link 
            href="/"
            className="inline-block px-8 py-3 rounded-full bg-white text-black font-bold text-xs uppercase tracking-[0.2em] hover:scale-105 transition-transform active:scale-95 text-center"
          >
            Launch Engine
          </Link>
        </motion.div>
      </div>
    </div>
  );
}