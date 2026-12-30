"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { validateGithubRepoUrl } from "@/lib/archive/validate-github";
import {
  extractZipEntriesBounded,
  MAX_ZIP_FILES_SENT,
  MAX_ZIP_SIZE_BYTES,
} from "@/lib/archive/zip-filter";
import styles from "./ArchiveHero.module.css";

type ZipSubmissionState =
  | "idle"
  | "selected"
  | "analyzing"
  | "failed_local"
  | "failed_after_submit";

const QUICK_EXAMPLES = ["vercel/next.js", "facebook/react", "expressjs/express"] as const;

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export interface ArchiveAnalyzerFormProps {
  activeMode: "github" | "zip";
  onModeChange: (mode: "github" | "zip") => void;
  onExploreExample: (trigger?: HTMLElement | null) => void;
}

export default function ArchiveAnalyzerForm({
  activeMode,
  onModeChange,
  onExploreExample,
}: ArchiveAnalyzerFormProps) {
  const router = useRouter();
  const githubInputId = useId();
  const githubErrorId = useId();
  const zipErrorId = useId();
  const zipDisclosureId = useId();
  const tabGithubRef = useRef<HTMLButtonElement>(null);
  const tabZipRef = useRef<HTMLButtonElement>(null);
  const githubInputRef = useRef<HTMLInputElement>(null);
  const zipInputRef = useRef<HTMLInputElement>(null);
  const zipDropzoneRef = useRef<HTMLButtonElement>(null);
  const zipActionBtnRef = useRef<HTMLButtonElement>(null);

  const [repoUrl, setRepoUrl] = useState("");
  const [githubError, setGithubError] = useState<string | null>(null);
  const [isNavigating, setIsNavigating] = useState(false);

  const [remaining, setRemaining] = useState<number | null>(null);
  const [maxLimit, setMaxLimit] = useState<number>(5);

  // Two-step ZIP workflow: Select -> Review selection -> Explicit Analyze ZIP
  const [selectedZip, setSelectedZip] = useState<File | null>(null);
  const [zipStatus, setZipStatus] = useState<ZipSubmissionState>("idle");
  const [zipError, setZipError] = useState<string | null>(null);
  const [skippedSecretsCount, setSkippedSecretsCount] = useState<number>(0);
  const [oversizedSkippedCount, setOversizedSkippedCount] = useState<number>(0);
  const [isDragging, setIsDragging] = useState(false);
  const [isAnalyzingZip, setIsAnalyzingZip] = useState(false);

  useEffect(() => {
    let mounted = true;
    const controller = new AbortController();

    fetch("/api/limits", { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!mounted || !data) return;
        if (typeof data.remaining === "number") setRemaining(data.remaining);
        if (typeof data.maxTokens === "number") setMaxLimit(data.maxTokens);
      })
      .catch((err) => {
        if (err?.name === "AbortError") return;
        // Silently keep readout unavailable rather than inventing fake counts.
      });

    return () => {
      mounted = false;
      controller.abort();
    };
  }, []);

  const switchMode = useCallback(
    (mode: "github" | "zip", focusTab = false) => {
      onModeChange(mode);
      if (focusTab) {
        (mode === "zip" ? tabZipRef : tabGithubRef).current?.focus();
      }
    },
    [onModeChange],
  );

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "Home") {
      e.preventDefault();
      switchMode("github", true);
    } else if (e.key === "End") {
      e.preventDefault();
      switchMode("zip", true);
    } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      switchMode(activeMode === "github" ? "zip" : "github", true);
    }
  };

  const handleGithubSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isNavigating) return;

    const result = validateGithubRepoUrl(repoUrl);
    if (!result.ok) {
      setGithubError(result.error);
      githubInputRef.current?.focus();
      return;
    }

    setGithubError(null);
    setIsNavigating(true);
    router.push(`/analyze?repo=${encodeURIComponent(result.normalizedUrl)}`);
  };

  const clearZipSelection = useCallback(() => {
    setSelectedZip(null);
    setZipStatus("idle");
    setZipError(null);
    setSkippedSecretsCount(0);
    setOversizedSkippedCount(0);
    if (zipInputRef.current) zipInputRef.current.value = "";
  }, []);

  const selectZipFile = useCallback((file: File | undefined) => {
    if (!file) return;
    // Always clear previous selection first so an invalid replacement can never
    // silently leave an earlier archive queued for analysis.
    setSelectedZip(null);
    setZipError(null);
    setSkippedSecretsCount(0);
    setOversizedSkippedCount(0);
    if (zipInputRef.current) zipInputRef.current.value = "";

    const isZip =
      file.name.toLowerCase().endsWith(".zip") || file.type === "application/zip";
    if (!isZip) {
      setZipStatus("failed_local");
      setZipError("Choose a .zip archive. Any previously selected file has been cleared.");
      return;
    }
    if (file.size > MAX_ZIP_SIZE_BYTES) {
      setZipStatus("failed_local");
      setZipError(
        `File is too large (${formatBytes(file.size)}). Max limit is 50 MB. Any previously selected file has been cleared.`,
      );
      return;
    }
    setSelectedZip(file);
    setZipStatus("selected");
  }, []);

  const analyzeSelectedZip = useCallback(async () => {
    if (!selectedZip || isAnalyzingZip) return;
    setZipError(null);
    setSkippedSecretsCount(0);
    setOversizedSkippedCount(0);
    setZipStatus("analyzing");
    setIsAnalyzingZip(true);

    let transmissionAttempted = false;

    try {
      const { default: JSZip } = await import("jszip");
      const contents = await JSZip.loadAsync(await selectedZip.arrayBuffer());
      const extracted = await extractZipEntriesBounded(Object.values(contents.files), {
        maxFiles: MAX_ZIP_FILES_SENT,
      });
      setSkippedSecretsCount(extracted.secretSkipped);
      setOversizedSkippedCount(extracted.oversizedSkipped);

      if (extracted.files.length === 0) {
        setZipStatus("failed_local");
        setZipError(
          extracted.secretSkipped > 0
            ? `No readable source code files remained after excluding ${extracted.secretSkipped} sensitive file${extracted.secretSkipped === 1 ? "" : "s"}. Nothing was sent.`
            : "No readable UTF-8 source files within the size limits. Nothing was sent.",
        );
        setIsAnalyzingZip(false);
        return;
      }

      transmissionAttempted = true;
      const response = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          isLocal: true,
          repoUrl: "Local.zip Codebase",
          localFiles: extracted.files,
        }),
      });

      const payload = (await response.json().catch(() => null)) as
        | (Record<string, unknown> & { error?: unknown; message?: unknown })
        | null;

      // Guard against API error payloads even when HTTP status is 2xx.
      if (!response.ok || !payload || Boolean(payload.error)) {
        const message =
          typeof payload?.error === "string"
            ? payload.error
            : typeof payload?.message === "string"
              ? payload.message
              : "Failed to route files to analysis engine.";
        throw new Error(message);
      }

      try {
        sessionStorage.setItem("localAnalysisResult", JSON.stringify(payload));
      } catch {
        throw new Error(
          "Analysis payload too large for browser storage. Please try a smaller repository.",
        );
      }

      router.push("/analyze?source=local");
    } catch (err) {
      setZipStatus(transmissionAttempted ? "failed_after_submit" : "failed_local");
      setZipError(
        err instanceof Error
          ? err.message
          : "Failed to extract or analyze the .zip archive.",
      );
      setIsAnalyzingZip(false);
    }
  }, [selectedZip, isAnalyzingZip, router]);

  const zipStatusText =
    zipStatus === "failed_after_submit"
      ? "Submission failed after sending was attempted · Ready to retry"
      : zipStatus === "failed_local"
        ? "Could not prepare ZIP · Nothing was sent"
        : "Selected · Not sent yet";

  const zipActionLabel = isAnalyzingZip
    ? "Analyzing…"
    : selectedZip
      ? zipStatus === "failed_after_submit"
        ? "Retry ZIP"
        : "Analyze ZIP"
      : "Choose ZIP";

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLButtonElement>) => {
      e.preventDefault();
      setIsDragging(false);
      if (isAnalyzingZip) return;
      selectZipFile(e.dataTransfer.files[0]);
    },
    [isAnalyzingZip, selectZipFile],
  );

  return (
    <div className={styles.heroContent}>
      <h1 className={styles.heroTitle}>
        See inside your
        <br />
        codebase.
      </h1>

      <p className={`${styles.heroSubtitle} ${styles.heroSubtitleDesktop}`}>
        Map dependencies, inspect runtime behavior
        <br />
        and see what a change could affect.
      </p>
      <p className={`${styles.heroSubtitle} ${styles.heroSubtitleMobile}`}>
        Map dependencies, trace runtime
        <br />
        and see what a change could affect.
      </p>

      <div className={styles.modeTabs} role="tablist" aria-label="Source type">
        <button
          ref={tabGithubRef}
          type="button"
          role="tab"
          id="archive-tab-github"
          className={styles.modeTab}
          aria-selected={activeMode === "github"}
          aria-controls="archive-panel-github"
          tabIndex={activeMode === "github" ? 0 : -1}
          onClick={() => switchMode("github")}
          onKeyDown={handleTabKeyDown}
        >
          GitHub URL
        </button>
        <button
          ref={tabZipRef}
          type="button"
          role="tab"
          id="archive-tab-zip"
          className={styles.modeTab}
          aria-selected={activeMode === "zip"}
          aria-controls="archive-panel-zip"
          tabIndex={activeMode === "zip" ? 0 : -1}
          onClick={() => switchMode("zip")}
          onKeyDown={handleTabKeyDown}
        >
          Upload ZIP
        </button>
      </div>

      {/* GitHub URL Panel */}
      <div
        role="tabpanel"
        id="archive-panel-github"
        aria-labelledby="archive-tab-github"
        hidden={activeMode !== "github"}
        className={styles.sourcePanel}
      >
        <form onSubmit={handleGithubSubmit} className={styles.analyzerForm} noValidate>
          <div className={styles.inputRow}>
            <div className={styles.inputWrap}>
              <label htmlFor={githubInputId} className={styles.srOnly}>
                Public GitHub repository URL
              </label>
              <input
                ref={githubInputRef}
                id={githubInputId}
                name="githubUrl"
                type="url"
                value={repoUrl}
                onChange={(e) => {
                  setRepoUrl(e.target.value);
                  if (githubError) setGithubError(null);
                }}
                disabled={isNavigating}
                placeholder="https://github.com/owner/repo"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-invalid={Boolean(githubError)}
                aria-describedby={githubError ? githubErrorId : undefined}
                className={styles.textInput}
              />
            </div>
            <button
              type="submit"
              disabled={isNavigating}
              className={styles.btnPrimary}
            >
              {isNavigating ? (
                <>
                  <span className={styles.spinner} aria-hidden="true" />
                  <span>Opening…</span>
                </>
              ) : (
                <>
                  <span>Analyze</span>
                  <span aria-hidden="true">→</span>
                </>
              )}
            </button>
          </div>
          {githubError && (
            <p id={githubErrorId} className={styles.inlineError} role="alert">
              {githubError}
            </p>
          )}
        </form>
      </div>

      {/* Two-Step Upload ZIP Panel (Select -> Review -> Analyze ZIP) */}
      <div
        role="tabpanel"
        id="archive-panel-zip"
        aria-labelledby="archive-tab-zip"
        hidden={activeMode !== "zip"}
        className={styles.sourcePanel}
      >
        <form
          className={styles.analyzerForm}
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (selectedZip) void analyzeSelectedZip();
            else zipInputRef.current?.click();
          }}
        >
          <input
            ref={zipInputRef}
            type="file"
            accept=".zip,application/zip"
            hidden
            disabled={isAnalyzingZip}
            aria-label="Select a ZIP archive"
            onChange={(e) => selectZipFile(e.target.files?.[0])}
          />

          <div className={`${styles.inputRow} ${styles.zipInputRow}`}>
            <button
              ref={zipDropzoneRef}
              type="button"
              disabled={isAnalyzingZip}
              aria-label={
                selectedZip
                  ? `Selected ${selectedZip.name}, ${formatBytes(selectedZip.size)}. Press Enter to replace.`
                  : "Drop a ZIP file here or press Enter to browse. Up to 50 MB."
              }
              aria-describedby={`${zipDisclosureId} ${zipError ? zipErrorId : ""}`.trim()}
              onClick={() => !isAnalyzingZip && zipInputRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                if (!isAnalyzingZip) setIsDragging(true);
              }}
              onDragLeave={(e) => {
                e.preventDefault();
                setIsDragging(false);
              }}
              onDrop={handleDrop}
              className={[
                styles.dropzone,
                isDragging ? styles.dropzoneDragover : "",
                zipError ? styles.dropzoneError : "",
                isAnalyzingZip ? styles.dropzoneDisabled : "",
              ]
                .filter(Boolean)
                .join(" ")}
            >
              <span className={styles.dropzoneLabel}>
                {selectedZip ? selectedZip.name : "Drop a ZIP here"}
              </span>
              <span className={styles.dropzoneLimit}>
                {selectedZip ? formatBytes(selectedZip.size) : "Up to 50 MB"}
              </span>
            </button>

            <button
              ref={zipActionBtnRef}
              aria-describedby={zipError ? `${zipDisclosureId} ${zipErrorId}` : zipDisclosureId}
              type="button"
              disabled={isAnalyzingZip}
              className={styles.btnPrimary}
              onClick={() => {
                if (selectedZip) void analyzeSelectedZip();
                else zipInputRef.current?.click();
              }}
            >
              {isAnalyzingZip ? (
                <>
                  <span className={styles.spinner} aria-hidden="true" />
                  <span>{zipActionLabel}</span>
                </>
              ) : (
                <>
                  <span>{zipActionLabel}</span>
                  <span aria-hidden="true">→</span>
                </>
              )}
            </button>
          </div>

          <div className={styles.zipDisclosureMobileHead}>ZIP up to 50 MB</div>

          {selectedZip && !isAnalyzingZip && (
            <div className={styles.zipSelectedBar} role="region" aria-label="Selected ZIP archive">
              <div className={styles.zipSelectedInfo}>
                <span className={styles.zipSelectedName}>{selectedZip.name}</span>
                <span className={styles.zipSelectedSize}>
                  {formatBytes(selectedZip.size)} · {zipStatusText}
                </span>
              </div>
              <div className={styles.zipSelectedActions}>
                <button
                  type="button"
                  className={styles.zipActionBtn}
                  onClick={() => zipInputRef.current?.click()}
                >
                  Replace
                </button>
                <button
                  type="button"
                  className={`${styles.zipActionBtn} ${styles.zipActionRemove}`}
                  onClick={() => {
                    clearZipSelection();
                    zipActionBtnRef.current?.focus();
                  }}
                >
                  Remove
                </button>
              </div>
            </div>
          )}

          {selectedZip && !isAnalyzingZip && (
            <div className={styles.zipSelectedBarDesktop} role="status" aria-live="polite">
              <div className={styles.zipSelectedInfo}>
                <span className={styles.zipSelectedName}>
                  {zipStatus === "failed_after_submit" ? "Retry archive: " : "Ready to analyze: "}
                  {selectedZip.name}
                </span>
                <span className={styles.zipSelectedSize}>
                  {formatBytes(selectedZip.size)} · {zipStatusText}
                </span>
              </div>
              <div className={styles.zipSelectedActions}>
                <button
                  type="button"
                  className={styles.zipActionBtn}
                  onClick={() => zipInputRef.current?.click()}
                >
                  Replace
                </button>
                <button
                  type="button"
                  className={`${styles.zipActionBtn} ${styles.zipActionRemove}`}
                  onClick={() => {
                    clearZipSelection();
                    zipDropzoneRef.current?.focus();
                  }}
                >
                  Remove
                </button>
              </div>
            </div>
          )}

          {isAnalyzingZip && (
            <div className={styles.zipStatusBanner} role="status" aria-live="polite">
              Extracting &amp; sending up to 40 filtered source files…
            </div>
          )}

          {!isAnalyzingZip && (skippedSecretsCount > 0 || oversizedSkippedCount > 0) && (
            <p className={styles.zipDisclosure} role="status" aria-live="polite">
              {skippedSecretsCount > 0 &&
                `Excluded ${skippedSecretsCount} sensitive file${skippedSecretsCount === 1 ? "" : "s"} (.env, keys, or credentials) before sending.`}
              {skippedSecretsCount > 0 && oversizedSkippedCount > 0 ? " " : ""}
              {oversizedSkippedCount > 0 &&
                `Skipped ${oversizedSkippedCount} oversized file${oversizedSkippedCount === 1 ? "" : "s"} over the extraction size limit.`}
            </p>
          )}

          <p id={zipDisclosureId} className={styles.zipDisclosure}>
            Clicking Analyze ZIP sends up to 40 extracted files to CodeAutopsy for
            analysis. Common secret filenames are skipped. Remove all secrets first.
          </p>

          {zipError && (
            <p id={zipErrorId} className={styles.inlineError} role="alert">
              {zipError}
            </p>
          )}
        </form>
      </div>

      {/* Live API Quota + Quiet Quick-Try Links */}
      <div className={styles.metaRow}>
        {remaining !== null && (
          <span className={styles.quotaPill}>
            <span
              className={`${styles.quotaDot} ${remaining === 0 ? styles.quotaDotEmpty : ""}`}
              aria-hidden="true"
            />
            {remaining} / {maxLimit} autopsies left today
          </span>
        )}
        {activeMode === "github" && (
          <span className={styles.tryRow}>
            <span>Try:</span>
            {QUICK_EXAMPLES.map((ex) => (
              <button
                key={ex}
                type="button"
                disabled={isNavigating}
                className={styles.tryBtn}
                onClick={() => {
                  setRepoUrl(`https://github.com/${ex}`);
                  setGithubError(null);
                  githubInputRef.current?.focus();
                }}
              >
                {ex}
              </button>
            ))}
          </span>
        )}
      </div>

      <div className={styles.exampleCtaWrap}>
        <button
          type="button"
          className={styles.btnExample}
          onClick={(e) => onExploreExample(e.currentTarget)}
        >
          <span>Explore an example</span>
          <span aria-hidden="true">→</span>
        </button>
      </div>
    </div>
  );
}
