// lib/design/validate.ts
// Deterministic invariant checks for generated HLD and LLD diagram outputs.

import type { HLDResult } from "./hld-builder";
import type { LLDResult } from "./lld-builder";

export interface DesignValidationResult {
  valid: boolean;
  errors: string[];
}

export function validateHLD(hld: HLDResult): DesignValidationResult {
  const errors: string[] = [];
  if (hld.isEmpty) {
    return { valid: true, errors };
  }

  // 1. Exact file count invariant: sum of runtimes == sum of layers == totalFiles
  //    AND for each runtime island, sum(layer.fileCount) == runtime.fileCount
  const runtimeSum = hld.runtimes.reduce((s, r) => s + r.fileCount, 0);
  const layerSum = hld.layers.reduce((s, l) => s + l.fileCount, 0);
  if (runtimeSum !== hld.totalFiles) {
    errors.push(
      `HLD runtime file count sum (${runtimeSum}) !== totalFiles (${hld.totalFiles})`,
    );
  }
  if (layerSum !== hld.totalFiles) {
    errors.push(
      `HLD layer file count sum (${layerSum}) !== totalFiles (${hld.totalFiles})`,
    );
  }
  for (const rt of hld.runtimes) {
    const rtLayerSum = rt.layers.reduce((s, l) => s + l.fileCount, 0);
    if (rtLayerSum !== rt.fileCount) {
      errors.push(
        `HLD runtime ${rt.id} layer sum (${rtLayerSum}) !== runtime.fileCount (${rt.fileCount})`,
      );
    }
  }

  // 2. Zero cross-stack layers invariant: every layer key is unique and scoped to one runtime
  const layerKeys = new Set<string>();
  for (const layer of hld.layers) {
    if (layerKeys.has(layer.key)) {
      errors.push(`Duplicate HLD layer key: ${layer.key}`);
    }
    layerKeys.add(layer.key);
    if (!layer.key.startsWith(`${layer.runtime}_`)) {
      errors.push(
        `HLD layer key ${layer.key} does not match its runtime ${layer.runtime}`,
      );
    }
  }

  // 3. No dangling edge endpoints
  for (const edge of hld.layerEdges) {
    if (!layerKeys.has(edge.from)) {
      errors.push(`HLD edge references missing source layer: ${edge.from}`);
    }
    if (!layerKeys.has(edge.to)) {
      errors.push(`HLD edge references missing target layer: ${edge.to}`);
    }
  }

  return { valid: errors.length === 0, errors };
}

export function validateLLD(lld: LLDResult): DesignValidationResult {
  const errors: string[] = [];
  if (lld.isEmpty) {
    return { valid: true, errors };
  }

  // 1. Unique Mermaid class IDs
  const seenIds = new Set<string>();
  for (const mod of lld.modules) {
    if (seenIds.has(mod.classId)) {
      errors.push(`Duplicate LLD classId: ${mod.classId}`);
    }
    seenIds.add(mod.classId);
  }

  // 2. Manifest arithmetic invariant
  const { shownCount, totalCandidateCount, omittedCount } = lld.manifest;
  if (shownCount !== lld.modules.length) {
    errors.push(
      `LLD manifest shownCount (${shownCount}) !== modules.length (${lld.modules.length})`,
    );
  }
  if (shownCount + omittedCount !== totalCandidateCount) {
    errors.push(
      `LLD manifest shown (${shownCount}) + omitted (${omittedCount}) !== total (${totalCandidateCount})`,
    );
  }

  // 3. No synthetic imports/dependents fields emitted in Mermaid
  if (/\+int imports =|\+int dependents =/.test(lld.mermaid)) {
    errors.push("LLD output contains synthetic imports/dependents fields");
  }

  // 4. UML dependency arrow invariant (imports must use `..>`, never `-->`)
  if (/-->\s+\w+/.test(lld.mermaid)) {
    errors.push("LLD imports edge uses association (-->) instead of dependency (..>)");
  }

  return { valid: errors.length === 0, errors };
}
