// CodeAutopsy Live: Vite integration. The runner replaces the app's
// vite.config.* (or astro.config.* / nuxt.config.*) with a small wrapper that
// loads the original config and passes it through wrap() (or wrapFramework()) below.
import { createRequire } from "node:module";

export function codeautopsyPlugin(opts) {
  const transform = createRequire(opts.transformPath)(opts.transformPath);
  return {
    name: "codeautopsy-live",
    enforce: "pre",
    transform(code, id) {
      if (!id || id.charCodeAt(0) === 0 || id.includes("/node_modules/")) return null;
      const file = id.split("?")[0];
      if (!transform.shouldInstrument(file, opts.repoRoot)) return null;
      let out = null;
      try {
        out = transform.transformCode(code, file, {
          repoRoot: opts.repoRoot,
          runtimeFile: opts.runtimeFile,
          moduleKind: "esm",
          sourceMaps: true,
        });
      } catch {
        out = null;
      }
      return out ? { code: out.code, map: out.map } : null;
    },
  };
}

export function wrap(userConfig, opts) {
  const cfg = userConfig && typeof userConfig === "object" ? { ...userConfig } : {};
  const plugins = Array.isArray(cfg.plugins) ? cfg.plugins : cfg.plugins ? [cfg.plugins] : [];
  cfg.plugins = [codeautopsyPlugin(opts), ...plugins];
  const server = { ...(cfg.server || {}) };
  server.host = "0.0.0.0";
  server.allowedHosts = true;
  if (opts.port) {
    server.port = opts.port;
    server.strictPort = true;
  }
  if (opts.publicHttps && server.hmr !== false) {
    server.hmr = { ...(typeof server.hmr === "object" ? server.hmr : {}), clientPort: 443, protocol: "wss" };
  }
  cfg.server = server;
  return cfg;
}

/**
 * Astro and Nuxt build with Vite and take extra Vite settings under `vite` in
 * their own config: the same plugin goes there, so the browser code and the
 * server-rendered code (which Vite loads itself, out of reach of the Node
 * preload) are both traced. The CLI sets host and port.
 */
export function wrapFramework(userConfig, opts) {
  if (typeof userConfig === "function") return async (...args) => wrapFramework(await userConfig(...args), opts);
  const cfg = userConfig && typeof userConfig === "object" ? { ...userConfig } : {};
  const vite = { ...(cfg.vite && typeof cfg.vite === "object" ? cfg.vite : {}) };
  const plugins = Array.isArray(vite.plugins) ? vite.plugins : vite.plugins ? [vite.plugins] : [];
  vite.plugins = [codeautopsyPlugin(opts), ...plugins];
  // Vite 6 answers 403 to requests for any host it doesn't know, such as the sandbox's preview address.
  const server = { ...(vite.server || {}), allowedHosts: true };
  if (opts.publicHttps && server.hmr !== false) {
    server.hmr = { ...(typeof server.hmr === "object" ? server.hmr : {}), clientPort: 443, protocol: "wss" };
  }
  vite.server = server;
  cfg.vite = vite;
  return cfg;
}

export default { wrap, wrapFramework, codeautopsyPlugin };
