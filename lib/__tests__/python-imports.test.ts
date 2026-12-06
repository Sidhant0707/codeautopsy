// lib/__tests__/python-imports.test.ts
import { extractPythonImports, keepModuleLevelCode, resolvePythonImports } from "../python-imports";

const FILES = new Set([
  "backend/app/__init__.py",
  "backend/app/main.py",
  "backend/app/models.py",
  "backend/app/api/__init__.py",
  "backend/app/api/routes.py",
  "src/flask/__init__.py",
  "src/flask/json/__init__.py",
  "src/flask/json/provider.py",
  "src/flask/typing.py",
  "scripts/seed.py",
  "scripts/helpers.py",
]);

describe("extractPythonImports", () => {
  it("reads plain, from, relative and parenthesised imports", () => {
    const src = `
import os, sys as system
from app.models import User, Item as I
from . import routes
from ..core import (
    config,
    security,
)
"""from docstring import ignored"""
`;
    expect(extractPythonImports(src)).toEqual([
      { level: 0, module: "app.models", names: ["User", "Item"] },
      { level: 1, module: "", names: ["routes"] },
      { level: 2, module: "core", names: ["config", "security"] },
      { level: 0, module: "os", names: [] },
      { level: 0, module: "sys", names: [] },
    ]);
  });

  it("with runtimeOnly, skips imports in functions and TYPE_CHECKING blocks", () => {
    const src = `
import typing as t
from .a import A
if t.TYPE_CHECKING:
    from .b import B
class Loader:
    def get(
        self,
        name: str,
    ) -> str:
        from .c import C
        return C
from .d import D
`;
    const modules = extractPythonImports(src, true).map((i) => i.module);
    expect(modules).toEqual(["a", "d", "typing"]);
    expect(keepModuleLevelCode("def f():\n    import x\nimport y\n")).toBe("def f():\n\nimport y\n");
  });
});

describe("resolvePythonImports", () => {
  it("resolves absolute imports from a nested project root", () => {
    const imports = extractPythonImports("from app.models import User\nfrom app.api import routes\n");
    expect(resolvePythonImports(imports, "backend/app/main.py", FILES).sort()).toEqual([
      "backend/app/api/__init__.py",
      "backend/app/api/routes.py",
      "backend/app/models.py",
    ]);
  });

  it("resolves relative imports and package submodules", () => {
    const imports = extractPythonImports("from .. import typing as ft\nfrom . import provider\n");
    expect(resolvePythonImports(imports, "src/flask/json/__init__.py", FILES).sort()).toEqual([
      "src/flask/json/provider.py",
      "src/flask/typing.py",
    ]);
  });

  it("does not mistake the standard library for a same-named package", () => {
    // `import json` inside flask/json/provider.py is the stdlib json module.
    const imports = extractPythonImports("import json\nimport typing as t\n");
    expect(resolvePythonImports(imports, "src/flask/json/provider.py", FILES)).toEqual([]);
  });

  it("resolves sibling scripts outside packages", () => {
    const imports = extractPythonImports("import helpers\n");
    expect(resolvePythonImports(imports, "scripts/seed.py", FILES)).toEqual(["scripts/helpers.py"]);
  });
});
