"use client";

import { useCallback, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import JSZip from "jszip";
import { Loader2, Upload } from "lucide-react";

const MAX_FILE_SIZE_BYTES = 50 * 1024 * 1024;

const BLOCKED_DIRS = [
  "node_modules/",
  ".git/",
  ".next/",
  "dist/",
  "build/",
  "coverage/",
  "vendor/",
];

const BLOCKED_EXTS = [
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".ico",
  ".svg",
  ".mp4",
  ".pdf",
  ".zip",
  ".lock",
  ".exe",
  ".dll",
];

export default function RepoZipDrop() {
  const [isDragging, setIsDragging] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const router = useRouter();

  const processZipFile = useCallback(
    async (file: File) => {
      setError(null);

      if (
        !file.name.toLowerCase().endsWith(".zip") &&
        file.type !== "application/zip"
      ) {
        setError("That is not a .zip archive. Please pick a standard zip file.");
        return;
      }

      if (file.size > MAX_FILE_SIZE_BYTES) {
        setError(
          `That archive is ${(file.size / 1024 / 1024).toFixed(1)} MB. The limit is 50 MB.`,
        );
        return;
      }

      setIsProcessing(true);

      try {
        const reader = new FileReader();

        reader.onload = async (event) => {
          try {
            const buffer = event.target?.result as ArrayBuffer;
            const zip = new JSZip();
            const contents = await zip.loadAsync(buffer);
            const extractedFiles: { path: string; content: string }[] = [];
            const pending: Promise<void>[] = [];

            contents.forEach((relativePath, zipEntry) => {
              if (zipEntry.dir) return;
              if (BLOCKED_DIRS.some((dir) => relativePath.includes(dir))) return;
              if (
                BLOCKED_EXTS.some((ext) =>
                  relativePath.toLowerCase().endsWith(ext),
                )
              ) {
                return;
              }
              pending.push(
                zipEntry.async("string").then((text) => {
                  if (text.trim().length > 0) {
                    extractedFiles.push({ path: relativePath, content: text });
                  }
                }),
              );
            });

            await Promise.all(pending);

            const prioritizedFiles = extractedFiles
              .sort((a, b) => a.path.split("/").length - b.path.split("/").length)
              .slice(0, 40);

            if (prioritizedFiles.length === 0) {
              setError("No readable source files were found in that archive.");
              setIsProcessing(false);
              return;
            }

            const response = await fetch("/api/analyze", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                isLocal: true,
                repoUrl: "Local.zip Codebase",
                localFiles: prioritizedFiles,
              }),
            });

            if (!response.ok) {
              const errorData = await response.json().catch(() => null);
              throw new Error(
                errorData?.error || "Failed to route files to the AI engine.",
              );
            }

            const data = await response.json();

            try {
              sessionStorage.setItem("localAnalysisResult", JSON.stringify(data));
            } catch (storageErr) {
              console.error("Session storage full:", storageErr);
              throw new Error(
                "Analysis payload too large for browser storage. Try a smaller repository.",
              );
            }

            router.push("/analyze?source=local");
          } catch (innerErr) {
            setError(
              innerErr instanceof Error
                ? innerErr.message
                : "Failed to parse repository structure.",
            );
            setIsProcessing(false);
          }
        };

        reader.onerror = () => {
          setError("The browser could not read that file. It may be corrupted.");
          setIsProcessing(false);
        };

        reader.readAsArrayBuffer(file);
      } catch (err) {
        console.error("Zip extraction error:", err);
        setError("Failed to extract the .zip file. It may be corrupted.");
        setIsProcessing(false);
      }
    },
    [router],
  );

  const openPicker = () => {
    if (!isProcessing) fileInputRef.current?.click();
  };

  return (
    <div className="flex w-full flex-col gap-2">
      <input
        type="file"
        accept=".zip,application/zip"
        className="hidden"
        ref={fileInputRef}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) processZipFile(file);
          if (fileInputRef.current) fileInputRef.current.value = "";
        }}
        aria-hidden="true"
        tabIndex={-1}
      />

      <div
        role="button"
        tabIndex={isProcessing ? -1 : 0}
        aria-label="Upload a local .zip archive to analyze"
        aria-disabled={isProcessing}
        onClick={openPicker}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openPicker();
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          setIsDragging(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          const file = e.dataTransfer.files[0];
          if (file) processZipFile(file);
        }}
        className={`flex w-full cursor-pointer items-center gap-3 rounded-[4px] border border-dashed px-4 py-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink ${
          isDragging
            ? "border-signal bg-signal-soft"
            : "border-ink/30 bg-paper hover:border-ink hover:bg-card"
        } ${isProcessing ? "cursor-wait opacity-70" : ""}`}
      >
        {isProcessing ? (
          <Loader2 className="size-4 shrink-0 animate-spin text-ink" aria-hidden />
        ) : (
          <Upload className="size-4 shrink-0 text-soft" aria-hidden />
        )}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-sm font-medium text-ink">
            {isProcessing
              ? "Unpacking and sending the highest-signal files…"
              : "Or drop a local .zip here"}
          </span>
          <span className="text-xs text-soft">
            Unpacked in your browser · up to 50 MB · nothing is cloned
          </span>
        </span>
      </div>

      {error && (
        <p role="alert" className="text-sm text-signal">
          {error}
        </p>
      )}
    </div>
  );
}
