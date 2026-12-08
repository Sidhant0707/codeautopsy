"use strict";
// CodeAutopsy Live: source transform used inside the sandbox.
//
// Wraps every function in the project's own files so the runtime (rt.js in the
// browser, node-preload.cjs on the server) can record which function ran, who
// called it, its arguments and its return value. DOM elements written in JSX get
// a data-ca-src="file:line" attribute so a click can be traced back to the JSX
// that rendered the element.
//
// The transform only adds code: it never changes parameters, `this`, `arguments`
// or the function's own control flow. Generators, getters/setters and class
// constructors are left alone.

const parser = require("@babel/parser");
const traverseMod = require("@babel/traverse");
const generateMod = require("@babel/generator");
const t = require("@babel/types");

const traverse = traverseMod.default || traverseMod;
const generate = generateMod.default || generateMod;

const MARK = "codeautopsy-instrumented";
const MAX_BYTES = 400000;
const CODE_EXT = /\.(?:[cm]?[jt]sx?)$/;
const SKIP_ANYWHERE = /(^|\/)(node_modules|\.next|\.nuxt|\.svelte-kit|\.output|\.git|\.codeautopsy|\.turbo|\.vercel|\.cache)(\/|$)/;
const SKIP_TOP = /^(dist|build|out|coverage|public|static)\//;
const SKIP_FILE = /(\.d\.ts|\.(test|spec|stories|story)\.[cm]?[jt]sx?|\.ca-user\.[cm]?[jt]s)$/;
const CONFIG_FILE = /(^|\/)[\w-]+\.config\.[cm]?[jt]s$/;
const SKIP_TAGS = new Set([
  "html", "head", "body", "script", "style", "title", "meta", "link", "noscript", "template", "base",
  "path", "g", "circle", "rect", "line", "polyline", "polygon", "ellipse", "defs", "use", "stop",
  "lineargradient", "radialgradient", "clippath", "mask", "symbol", "tspan", "pattern", "filter",
]);
const ROUTE_METHODS = new Set(["get", "post", "put", "patch", "delete", "all", "use", "options", "head"]);

function toPosix(p) {
  return String(p).replace(/\\/g, "/");
}

/** Repo-relative path, or null when the file is outside the repo. */
function relPath(file, repoRoot) {
  const f = toPosix(file).split("?")[0];
  const root = toPosix(repoRoot || "").replace(/\/+$/, "");
  if (!root) return f.replace(/^\/+/, "");
  if (f === root || !f.startsWith(root + "/")) return null;
  return f.slice(root.length + 1);
}

function shouldInstrument(file, repoRoot) {
  const f = toPosix(file).split("?")[0];
  if (!CODE_EXT.test(f) || SKIP_FILE.test(f)) return false;
  const rel = relPath(f, repoRoot);
  if (rel === null) return false;
  if (SKIP_ANYWHERE.test(rel) || SKIP_TOP.test(rel) || CONFIG_FILE.test(rel)) return false;
  return true;
}

function parserPlugins(file) {
  const ts = /\.[cm]?tsx?$/.test(file);
  const plugins = ["decorators-legacy", "importAttributes", "explicitResourceManagement"];
  if (ts) plugins.push("typescript");
  if (!ts || /x$/.test(file)) plugins.push("jsx");
  return plugins;
}

function keyName(key, computed) {
  if (!computed && t.isIdentifier(key)) return key.name;
  if (t.isStringLiteral(key) || t.isNumericLiteral(key)) return String(key.value);
  if (t.isPrivateName(key)) return "#" + key.id.name;
  return "[computed]";
}

function memberName(node) {
  if (t.isIdentifier(node)) return node.name;
  if (t.isThisExpression(node)) return "this";
  if (t.isMemberExpression(node) || t.isOptionalMemberExpression(node)) {
    const obj = memberName(node.object);
    const prop = node.computed ? keyName(node.property, true) : keyName(node.property, false);
    return obj ? obj + "." + prop : prop;
  }
  if (t.isCallExpression(node)) return memberName(node.callee) + "()";
  return "";
}

function jsxName(n) {
  if (t.isJSXIdentifier(n)) return n.name;
  if (t.isJSXMemberExpression(n)) return jsxName(n.object) + "." + n.property.name;
  if (t.isJSXNamespacedName(n)) return n.namespace.name + ":" + n.name.name;
  return "?";
}

function className(path) {
  const cls = path.findParent((p) => p.isClass());
  if (!cls) return "";
  if (cls.node.id) return cls.node.id.name;
  const parent = cls.parentPath;
  if (parent && parent.isVariableDeclarator() && t.isIdentifier(parent.node.id)) return parent.node.id.name;
  return "";
}

/** Name of the variable / property / export that a call expression's result is assigned to. */
function assignedName(path) {
  const p = path.parentPath;
  if (!p) return "";
  if (p.isVariableDeclarator() && t.isIdentifier(p.node.id)) return p.node.id.name;
  if ((p.isObjectProperty() || p.isClassProperty()) && p.node.value === path.node) return keyName(p.node.key, p.node.computed);
  if (p.isAssignmentExpression()) return memberName(p.node.left);
  if (p.isExportDefaultDeclaration()) return "default export";
  if (p.isCallExpression()) return assignedName(p);
  return "";
}

function routeLabel(call) {
  // app.get("/todos", handler) / router.post("/x", ...) -> "POST /todos"
  const callee = call.callee;
  if (!t.isMemberExpression(callee) || callee.computed || !t.isIdentifier(callee.property)) return "";
  const method = callee.property.name.toLowerCase();
  if (!ROUTE_METHODS.has(method)) return "";
  const first = call.arguments[0];
  const where = t.isStringLiteral(first) ? first.value : t.isTemplateLiteral(first) && first.quasis.length === 1 ? first.quasis[0].value.cooked : "";
  if (!where && method !== "use") return "";
  return (method === "use" ? "middleware" : method.toUpperCase()) + (where ? " " + where : "");
}

function fnInfo(path, rel) {
  const n = path.node;
  const p = path.parentPath;
  let name = "";
  let kind = "fn";

  if (n.id && n.id.name) name = n.id.name;
  else if (t.isObjectMethod(n) || t.isClassMethod(n) || t.isClassPrivateMethod(n)) {
    const k = keyName(n.key, n.computed);
    const cls = t.isObjectMethod(n) ? "" : className(path);
    name = cls ? cls + "." + k : k;
    kind = "method";
  } else if (p.isVariableDeclarator() && t.isIdentifier(p.node.id)) name = p.node.id.name;
  else if ((p.isObjectProperty() || p.isClassProperty() || p.isClassPrivateProperty()) && p.node.value === n) {
    const k = keyName(p.node.key, p.node.computed);
    const cls = p.isObjectProperty() ? "" : className(path);
    name = cls ? cls + "." + k : k;
  } else if (p.isAssignmentExpression() && p.node.right === n) name = memberName(p.node.left);
  else if (p.isJSXExpressionContainer() && p.parentPath && p.parentPath.isJSXAttribute()) {
    const attr = jsxName(p.parentPath.node.name);
    const el = p.parentPath.parentPath && p.parentPath.parentPath.node.name ? jsxName(p.parentPath.parentPath.node.name) : "";
    name = attr + (el ? " on <" + el + ">" : "");
    kind = "handler";
  } else if (p.isCallExpression() && p.node.callee !== n) {
    const callee = memberName(p.node.callee);
    const short = callee.split(".").pop() || callee;
    const route = routeLabel(p.node);
    if (route) {
      name = route;
      kind = "route";
    } else if (/^(memo|forwardRef|useCallback|useMemo|observer|withRouter|connect\(\))$/.test(short) || /^React\.(memo|forwardRef)$/.test(callee)) {
      name = assignedName(p) || short + " callback";
      if (short === "useMemo") kind = "memo";
    } else {
      name = (short || "anonymous") + " callback";
      kind = /^use(Layout|Insertion)?Effect$/.test(short) ? "effect" : "callback";
    }
  } else if (p.isNewExpression() && p.node.callee !== n) {
    name = "new " + (memberName(p.node.callee) || "object") + " callback";
    kind = "callback";
  } else if (p.isExportDefaultDeclaration()) {
    name = "default export";
  } else if (p.isArrowFunctionExpression() || p.isReturnStatement()) {
    name = "returned function";
  }
  if (!name) name = "anonymous";

  if (kind === "fn" || kind === "method") {
    if (/^use[A-Z0-9]/.test(name)) kind = "hook";
    else if (/^[A-Z]/.test(name) && containsJsx(path)) kind = "component";
    else if (/^(handle|on)[A-Z]/.test(name.split(".").pop())) kind = "handler";
    else if (/(^|\/)route\.[cm]?[jt]sx?$/.test(rel) && /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(name)) kind = "route";
    else if (/(^|\/)pages\/api\//.test(rel) && name === "default export") kind = "route";
  }
  return { name, kind };
}

function containsJsx(path) {
  let found = false;
  path.traverse({
    JSXElement(p) { found = true; p.stop(); },
    JSXFragment(p) { found = true; p.stop(); },
  });
  return found;
}

function paramNames(params) {
  const names = [];
  for (const param of params) {
    if (t.isIdentifier(param) && param.name === "this") continue;
    if (t.isTSParameterProperty(param)) continue;
    const ids = t.getBindingIdentifiers(param);
    for (const key of Object.keys(ids)) {
      if (key !== "this" && names.length < 8) names.push(key);
    }
  }
  return names;
}

// process.env.NAME, process.env["NAME"] and import.meta.env.NAME: the settings an app reads.
function isProcessEnv(node) {
  return t.isMemberExpression(node) && !node.computed && t.isIdentifier(node.object, { name: "process" }) && t.isIdentifier(node.property, { name: "env" });
}
function isImportMetaEnv(node) {
  return (
    t.isMemberExpression(node) && !node.computed && t.isMetaProperty(node.object) &&
    node.object.meta.name === "import" && node.object.property.name === "meta" && t.isIdentifier(node.property, { name: "env" })
  );
}
function isEnvObject(node) {
  return isProcessEnv(node) || isImportMetaEnv(node);
}
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
function envName(node) {
  if (!t.isMemberExpression(node) || !isEnvObject(node.object)) return null;
  const name = !node.computed && t.isIdentifier(node.property) ? node.property.name : node.computed && t.isStringLiteral(node.property) ? node.property.value : null;
  return name && ENV_NAME.test(name) ? name : null;
}
/** A read, not a write: `process.env.X = …`, `delete process.env.X` and `process.env.X++` are left alone. */
function isEnvRead(path) {
  const p = path.parentPath;
  if (!p) return false;
  if ((p.isAssignmentExpression() || p.isAssignmentPattern()) && p.node.left === path.node) return false;
  if (p.isUpdateExpression()) return false;
  if (p.isUnaryExpression({ operator: "delete" })) return false;
  if ((p.isForInStatement() || p.isForOfStatement()) && p.node.left === path.node) return false;
  return true;
}

function call(obj, method, args) {
  return t.callExpression(t.memberExpression(t.identifier(obj), t.identifier(method)), args);
}

/**
 * Instruments one file. Returns null when there is nothing to do (or the file
 * can't be parsed), otherwise { code, map, functions, elements }.
 *
 * opts.repoRoot     absolute repo root (paths in events are relative to it)
 * opts.runtimeFile  absolute path of rt.js to import first (omit on Node, where
 *                   the preload already installed the runtime)
 * opts.moduleKind   "esm" | "cjs" | "auto" (default auto: follow the file)
 * opts.sourceMaps   produce a source map
 */
function transformCode(code, file, opts) {
  opts = opts || {};
  if (typeof code !== "string" || code.length > MAX_BYTES || code.indexOf(MARK) !== -1) return null;
  const filePosix = toPosix(file).split("?")[0];
  const rel = relPath(filePosix, opts.repoRoot);
  if (rel === null) return null;

  let ast;
  try {
    ast = parser.parse(code, {
      sourceType: "unambiguous",
      sourceFilename: filePosix,
      allowReturnOutsideFunction: true,
      allowAwaitOutsideFunction: true,
      allowImportExportEverywhere: true,
      allowUndeclaredExports: true,
      plugins: parserPlugins(filePosix),
    });
  } catch (err) {
    return null;
  }

  const meta = [];
  let elements = 0;
  let envReads = 0;
  const done = new WeakSet();

  function instrumentFunction(path) {
    const n = path.node;
    if (done.has(n)) return;
    done.add(n);
    if (n.generator || !n.body || n.declare) return;
    if ((t.isClassMethod(n) || t.isObjectMethod(n) || t.isClassPrivateMethod(n)) && n.kind !== "method") return;
    if (t.isClassMethod(n) && n.abstract) return;

    const info = fnInfo(path, rel);
    const line = n.loc ? n.loc.start.line : 0;
    const params = paramNames(n.params);
    const idx = meta.push([info.name, line, info.kind, params]) - 1;
    const isAsync = !!n.async;

    if (!t.isBlockStatement(n.body)) {
      n.body = t.blockStatement([t.returnStatement(n.body)]);
      if ("expression" in n) n.expression = false;
    }

    path.get("body").traverse({
      Function(p) { p.skip(); },
      Class(p) { p.skip(); },
      ReturnStatement(p) {
        if (done.has(p.node) || !p.node.argument) return;
        done.add(p.node);
        p.node.argument = call("__caH", "r", [t.identifier("__caS"), p.node.argument]);
      },
      AwaitExpression(p) {
        if (done.has(p.node)) return;
        done.add(p.node);
        const inner = t.awaitExpression(call("__caH", "s", [t.identifier("__caS"), p.node.argument]));
        done.add(inner);
        p.replaceWith(call("__caH", "u", [t.identifier("__caS"), inner]));
      },
      CatchClause(p) {
        if (!isAsync || done.has(p.node)) return;
        done.add(p.node);
        p.node.body.body.unshift(t.expressionStatement(call("__caH", "u", [t.identifier("__caS")])));
      },
      TryStatement(p) {
        if (!isAsync || done.has(p.node) || !p.node.finalizer) return;
        done.add(p.node);
        p.node.finalizer.body.unshift(t.expressionStatement(call("__caH", "u", [t.identifier("__caS")])));
      },
    });

    const body = n.body;
    const statements = [
      t.variableDeclaration("const", [
        t.variableDeclarator(t.identifier("__caH"), t.callExpression(t.identifier("__caM"), [])),
        t.variableDeclarator(t.identifier("__caS"), call("__caH", "e", [t.numericLiteral(idx)])),
      ]),
    ];
    if (params.length) {
      statements.push(
        t.ifStatement(
          t.identifier("__caS"),
          t.expressionStatement(call("__caH", "a", [t.identifier("__caS"), t.arrayExpression(params.map((p) => t.identifier(p)))])),
        ),
      );
    }
    statements.push(
      t.tryStatement(
        t.blockStatement(body.body),
        t.catchClause(
          t.identifier("__caE"),
          t.blockStatement([
            t.expressionStatement(call("__caH", "x", [t.identifier("__caS"), t.identifier("__caE")])),
            t.throwStatement(t.identifier("__caE")),
          ]),
        ),
        t.blockStatement([t.expressionStatement(call("__caH", "l", [t.identifier("__caS")]))]),
      ),
    );
    // Keep "use server" / "use memo" style directives as the first thing in the body.
    n.body = t.blockStatement(statements, body.directives || []);
  }

  try {
    traverse(ast, {
      Function: { exit: instrumentFunction },
      // Reports a setting that's read but has no value (name and line only, never the value).
      MemberExpression(path) {
        const name = envName(path.node);
        if (!name || done.has(path.node) || !isEnvRead(path)) return;
        done.add(path.node);
        const line = path.node.loc ? path.node.loc.start.line : 0;
        const wrapped = t.callExpression(t.identifier("__caV"), [t.stringLiteral(name), path.node, t.numericLiteral(line)]);
        done.add(wrapped);
        envReads++;
        path.replaceWith(wrapped);
        path.skip();
      },
      // const { A, B } = process.env
      VariableDeclarator(path) {
        const { id, init } = path.node;
        if (!init || !isEnvObject(init) || !t.isObjectPattern(id) || done.has(init)) return;
        const names = [];
        for (const prop of id.properties) {
          if (t.isObjectProperty(prop) && !prop.computed) {
            const key = t.isIdentifier(prop.key) ? prop.key.name : t.isStringLiteral(prop.key) ? prop.key.value : null;
            if (key && ENV_NAME.test(key)) names.push(key);
          }
        }
        if (!names.length) return;
        done.add(init);
        const line = init.loc ? init.loc.start.line : 0;
        envReads++;
        path.node.init = t.callExpression(t.identifier("__caVO"), [init, t.arrayExpression(names.map((n) => t.stringLiteral(n))), t.numericLiteral(line)]);
      },
      JSXOpeningElement(path) {
        const nameNode = path.node.name;
        let tag = "";
        if (t.isJSXIdentifier(nameNode)) tag = nameNode.name;
        else if (t.isJSXMemberExpression(nameNode) && t.isJSXIdentifier(nameNode.object) && /^(motion|m)$/.test(nameNode.object.name)) tag = nameNode.property.name;
        if (!tag || !/^[a-z]/.test(tag) || SKIP_TAGS.has(tag.toLowerCase())) return;
        const attrs = path.node.attributes;
        for (const a of attrs) {
          if (t.isJSXAttribute(a) && a.name && a.name.name === "data-ca-src") return;
        }
        const loc = path.node.loc;
        if (!loc) return;
        attrs.push(t.jsxAttribute(t.jsxIdentifier("data-ca-src"), t.stringLiteral(rel + ":" + loc.start.line)));
        elements++;
      },
    });
  } catch (err) {
    return null;
  }

  if (!meta.length && !elements && !envReads) return null;

  const body = ast.program.body;
  const isModule = ast.program.sourceType === "module";
  const kind = opts.moduleKind === "esm" || opts.moduleKind === "cjs" ? opts.moduleKind : isModule ? "esm" : "cjs";
  const preamble = [];
  if (opts.runtimeFile) {
    let spec = toPosix(require("path").relative(require("path").dirname(filePosix), toPosix(opts.runtimeFile)));
    if (!spec.startsWith(".")) spec = "./" + spec;
    preamble.push(
      kind === "esm"
        ? t.importDeclaration([], t.stringLiteral(spec))
        : t.expressionStatement(t.callExpression(t.identifier("require"), [t.stringLiteral(spec)])),
    );
  }
  if (meta.length) {
    // Function declarations (not consts) are hoisted with their bodies, so a
    // function called during a circular import, before this module's body has
    // run, still works. Without the runtime, __caNoop() hands out a no-op handle.
    const snippet =
      "function __caM(){return __caM.h||(globalThis.__CA&&globalThis.__CA.m?globalThis.__CA.m(" +
      JSON.stringify(rel) + "," + JSON.stringify(meta) +
      ",function(h){__caM.h=h}):__caNoop())}" +
      "function __caNoop(){var f=function(){return 0},i=function(s,v){return v};return{e:f,a:f,l:f,x:f,r:i,s:i,u:i}}";
    preamble.push(...parser.parse(snippet, { sourceType: "script" }).program.body);
  }
  if (envReads) {
    // Hoisted like __caM, so reads at the top of the module and in circular imports work.
    const snippet =
      "function __caV(n,v,l){if(v===undefined||v===\"\"){var c=globalThis.__CA;if(c&&c.env)c.env(" + JSON.stringify(rel) + ",n,l)}return v}" +
      "function __caVO(o,ns,l){for(var i=0;i<ns.length;i++)__caV(ns[i],o?o[ns[i]]:undefined,l);return o}";
    preamble.push(...parser.parse(snippet, { sourceType: "script" }).program.body);
  }
  body.unshift(...preamble);

  let out;
  try {
    out = generate(
      ast,
      { retainLines: true, sourceMaps: !!opts.sourceMaps, sourceFileName: filePosix, jsescOption: { minimal: true } },
      code,
    );
  } catch (err) {
    return null;
  }
  return { code: out.code + "\n/*" + MARK + "*/", map: out.map || null, functions: meta.length, elements };
}

/**
 * Strips TypeScript syntax so a config file (e.g. next.config.ts) can be loaded
 * by plain Node. Returns null for TypeScript that has runtime meaning (enums,
 * namespaces, parameter properties).
 */
function stripTypes(code, file) {
  let ast;
  try {
    ast = parser.parse(code, { sourceType: "module", plugins: ["typescript", "decorators-legacy", "importAttributes"], sourceFilename: file });
  } catch (err) {
    return null;
  }
  let unsupported = false;
  const TYPE_KEYS = ["typeAnnotation", "returnType", "typeParameters", "typeArguments", "superTypeParameters"];
  try {
    traverse(ast, {
      enter(path) {
        const n = path.node;
        if (t.isTSEnumDeclaration(n) || (t.isTSModuleDeclaration(n) && !n.declare) || t.isTSParameterProperty(n)) {
          unsupported = true;
          path.stop();
          return;
        }
        if (
          t.isTSInterfaceDeclaration(n) || t.isTSTypeAliasDeclaration(n) || t.isTSDeclareFunction(n) ||
          (t.isTSModuleDeclaration(n) && n.declare) || (t.isVariableDeclaration(n) && n.declare) ||
          (t.isClassDeclaration(n) && n.declare) ||
          (t.isImportDeclaration(n) && (n.importKind === "type" || (n.specifiers.length > 0 && n.specifiers.every((s) => s.importKind === "type")))) ||
          ((t.isExportNamedDeclaration(n) || t.isExportAllDeclaration(n)) && n.exportKind === "type")
        ) {
          path.remove();
          return;
        }
        if (t.isImportDeclaration(n)) n.specifiers = n.specifiers.filter((s) => s.importKind !== "type");
        if (t.isExportNamedDeclaration(n) && n.specifiers) n.specifiers = n.specifiers.filter((s) => s.exportKind !== "type");
        if (t.isTSAsExpression(n) || t.isTSSatisfiesExpression(n) || t.isTSNonNullExpression(n) || t.isTSTypeAssertion(n) || t.isTSInstantiationExpression(n)) {
          path.replaceWith(n.expression);
          return;
        }
        for (const key of TYPE_KEYS) if (n[key]) n[key] = null;
        if (n.implements) n.implements = null;
        if (n.optional && (t.isIdentifier(n) || t.isPattern(n))) n.optional = false;
        if (n.definite) n.definite = false;
        if ("accessibility" in n) n.accessibility = null;
        if (n.readonly) n.readonly = false;
        if (n.abstract) n.abstract = false;
        if ((t.isClassProperty(n) || t.isClassMethod(n)) && n.declare) path.remove();
      },
    });
  } catch (err) {
    return null;
  }
  if (unsupported) return null;
  try {
    return generate(ast, { retainLines: true, jsescOption: { minimal: true } }, code).code;
  } catch (err) {
    return null;
  }
}

/**
 * The code in a source file, for scanning it with regular expressions: comments
 * and the insides of strings, template literals and regex literals become spaces
 * (newlines are kept, so positions and line numbers stay the same).
 * Kept as code: the ${…} parts of template literals, and a string right after
 * `env[` (process.env["NAME"]). Quotes don't run past the end of a line, so an
 * apostrophe in JSX text only blanks the rest of that line.
 * For .vue / .svelte / .astro files only <script> blocks (and Astro's front
 * matter) count as code.
 */
function codeOnly(text, file) {
  const n = text.length;
  const out = text.split("");
  const blank = (from, to) => {
    for (let k = from; k < to && k < n; k++) if (out[k] !== "\n") out[k] = " ";
  };
  if (/\.(vue|svelte|astro)$/i.test(String(file || ""))) {
    // Blank everything outside <script> blocks first, then treat the rest as JS.
    const keep = [];
    const re = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(text))) keep.push([m.index + m[0].indexOf(">") + 1, m.index + m[0].length - "</script>".length]);
    if (/\.astro$/i.test(file)) {
      const fm = /^\s*---\r?\n([\s\S]*?)\r?\n---/.exec(text);
      if (fm) keep.push([fm.index + fm[0].indexOf("\n") + 1, fm.index + fm[0].lastIndexOf("---")]);
    }
    keep.sort((a, b) => a[0] - b[0]);
    let at = 0;
    for (const [a, b] of keep) {
      blank(at, a);
      at = Math.max(at, b);
    }
    blank(at, n);
    text = out.join("");
  }

  const REGEX_BEFORE = "(,=:[!&|?{};+-*%~^";
  const stack = []; // brace depth where each open ${ started
  let depth = 0;
  let prev = "";
  let i = 0;

  // Scans template text from j; returns the index to continue from.
  function template(j) {
    const start = j;
    while (j < n) {
      const ch = text[j];
      if (ch === "\\") {
        j += 2;
        continue;
      }
      if (ch === "`") {
        blank(start, j);
        return j + 1;
      }
      if (ch === "$" && text[j + 1] === "{") {
        blank(start, j);
        stack.push(depth);
        return j + 2;
      }
      j++;
    }
    blank(start, n);
    return n;
  }

  while (i < n) {
    const c = text[i];
    const d = text[i + 1];
    if (c === "/" && d === "/") {
      let j = text.indexOf("\n", i);
      if (j === -1) j = n;
      blank(i, j);
      i = j;
      continue;
    }
    if (c === "/" && d === "*") {
      let j = text.indexOf("*/", i + 2);
      j = j === -1 ? n : j + 2;
      blank(i, j);
      i = j;
      continue;
    }
    // A ' right after a letter is an apostrophe in JSX text (Don't), not a string.
    if (c === "'" && i > 0 && /[A-Za-z0-9]/.test(text[i - 1])) {
      i++;
      continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < n && text[j] !== c && text[j] !== "\n") j += text[j] === "\\" ? 2 : 1;
      if (!/env\s*\[\s*$/.test(text.slice(Math.max(0, i - 24), i))) blank(i + 1, j);
      i = j < n && text[j] === c ? j + 1 : j;
      prev = c;
      continue;
    }
    if (c === "`") {
      i = template(i + 1);
      prev = "`";
      continue;
    }
    if (c === "/" && (prev === "" || REGEX_BEFORE.includes(prev))) {
      let j = i + 1;
      let inClass = false;
      while (j < n && text[j] !== "\n") {
        const ch = text[j];
        if (ch === "\\") {
          j += 2;
          continue;
        }
        if (ch === "[") inClass = true;
        else if (ch === "]") inClass = false;
        else if (ch === "/" && !inClass) break;
        j++;
      }
      blank(i + 1, j);
      i = j + 1;
      prev = "/";
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") {
      if (stack.length && stack[stack.length - 1] === depth) {
        stack.pop();
        i = template(i + 1);
        prev = "`";
        continue;
      }
      depth--;
    }
    if (c !== " " && c !== "\t" && c !== "\n" && c !== "\r") prev = c;
    i++;
  }
  return out.join("");
}

module.exports = { transformCode, shouldInstrument, relPath, stripTypes, codeOnly, MARK };
