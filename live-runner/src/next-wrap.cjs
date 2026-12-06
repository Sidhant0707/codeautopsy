"use strict";
// CodeAutopsy Live: Next.js integration. The runner replaces next.config.* with
// a wrapper that calls withCodeAutopsy(originalConfig, options).

function unwrapModule(mod) {
  if (mod && typeof mod === "object" && "default" in mod && Object.keys(mod).every((k) => k === "default" || k === "__esModule")) {
    return mod.default;
  }
  return mod;
}

function stripFrameHeaders(rules) {
  if (!Array.isArray(rules)) return rules;
  return rules
    .map((rule) => ({
      ...rule,
      headers: (rule.headers || [])
        .filter((h) => !/^x-frame-options$/i.test(h.key))
        .map((h) =>
          /^content-security-policy$/i.test(h.key) ? { ...h, value: String(h.value).replace(/frame-ancestors[^;]*;?/gi, "").trim() } : h,
        )
        .filter((h) => String(h.value || "").trim() !== ""),
    }))
    .filter((rule) => rule.headers.length > 0); // Next.js rejects rules with no headers
}

function patch(cfg, opts) {
  const loader = {
    loader: opts.loaderPath,
    options: { repoRoot: opts.repoRoot, runtimeFile: opts.runtimeFile, transformPath: opts.transformPath },
  };
  const userWebpack = cfg.webpack;
  cfg.webpack = function codeautopsyWebpack(config, ctx) {
    const out = typeof userWebpack === "function" ? userWebpack(config, ctx) || config : config;
    out.module = out.module || {};
    out.module.rules = out.module.rules || [];
    out.module.rules.unshift({
      test: /\.(c|m)?(j|t)sx?$/,
      exclude: /[\\/](node_modules|\.next|\.codeautopsy)[\\/]/,
      enforce: "pre",
      use: [loader],
    });
    return out;
  };
  if (!opts.nextMajor || opts.nextMajor >= 15) {
    cfg.allowedDevOrigins = [...(cfg.allowedDevOrigins || []), "*.e2b.app", "*.e2b.dev", "localhost", "127.0.0.1"];
  }
  // The app is shown inside CodeAutopsy's iframe: drop headers that forbid framing.
  const userHeaders = cfg.headers;
  if (typeof userHeaders === "function") {
    cfg.headers = async function codeautopsyHeaders() {
      return stripFrameHeaders(await userHeaders());
    };
  }
  return cfg;
}

function withCodeAutopsy(userConfig, opts) {
  return async function codeautopsyNextConfig(phase, ctx) {
    let cfg = unwrapModule(userConfig);
    if (typeof cfg === "function") cfg = await cfg(phase, ctx);
    cfg = (await cfg) || {};
    return patch({ ...cfg }, opts);
  };
}

module.exports = { withCodeAutopsy, patch };
