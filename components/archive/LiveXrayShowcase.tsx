"use client";

import Image from "next/image";
import { useState } from "react";
import {
  LIVE_DEMO_META,
  LIVE_DEMO_TRACES,
  type LiveDemoLayer,
  type LiveDemoTraceId,
} from "@/lib/archive/live-demo-traces";
import styles from "./LiveXrayShowcase.module.css";

const LAYER_LABELS: Record<LiveDemoLayer, string> = {
  client: "Client",
  validation: "Validation",
  network: "Network",
  server: "Server",
  persistence: "JSON file",
};

export default function LiveXrayShowcase() {
  const [traceId, setTraceId] = useState<LiveDemoTraceId>("valid");
  // Default focus highlights the decisive divergence stage immediately without clicking 11 steps
  const [stageIdx, setStageIdx] = useState<number>(4);
  const [announcement, setAnnouncement] = useState<string>("");

  const trace = LIVE_DEMO_TRACES[traceId];
  const activeStage = trace.stages[Math.min(stageIdx, trace.stages.length - 1)];
  const isEmpty = traceId === "empty";

  const selectTrace = (next: LiveDemoTraceId) => {
    setTraceId(next);
    // Land on the validation rejection (index 2) for Empty, or persistence completion (index 4) for Buy milk
    const defaultIdx = next === "empty" ? 2 : 4;
    setStageIdx(defaultIdx);
    setAnnouncement(
      `${LIVE_DEMO_TRACES[next].toggleLabel}: ${LIVE_DEMO_TRACES[next].outcomeBadge}`,
    );
  };

  // Visual rail reach: empty stops at node 2 (50%), valid reaches node 4 (94%)
  const railWidth = isEmpty ? "calc(50% - 16px)" : "calc(100% - 32px)";
  const railColor = isEmpty ? "#ffab90" : "#d5e65b";

  return (
    <section
      id="live-xray-showcase"
      className={styles.section}
      aria-labelledby="live-xray-heading"
    >
      <div className={styles.inner}>
        <div
          role="status"
          aria-live="polite"
          aria-atomic="true"
          style={{
            position: "absolute",
            width: 1,
            height: 1,
            overflow: "hidden",
            clip: "rect(0, 0, 0, 0)",
            whiteSpace: "nowrap",
          }}
        >
          {announcement}
        </div>

        <div className={styles.headerRow}>
          <div className={styles.headerCopy}>
            <div className={styles.eyebrow}>
              <span className={styles.eyebrowDot} aria-hidden="true" />
              <span>Recorded Live X-ray session · {LIVE_DEMO_META.repo}</span>
            </div>
            <h2 id="live-xray-heading" className={styles.title}>
              Same button. Two different paths.
            </h2>
            <p className={styles.subtitle}>
              See why one click stops at validation while another reaches the server.
            </p>
          </div>

          <div
            className={styles.switcher}
            role="group"
            aria-label="Recorded Add todo interactions"
          >
            <button
              type="button"
              aria-pressed={isEmpty}
              className={`${styles.switchBtn} ${isEmpty ? styles.switchBtnActiveEmpty : ""}`}
              onClick={() => selectTrace("empty")}
            >
              <span className={styles.switchDot} aria-hidden="true" />
              Empty submit
            </button>
            <button
              type="button"
              aria-pressed={!isEmpty}
              className={`${styles.switchBtn} ${!isEmpty ? styles.switchBtnActiveValid : ""}`}
              onClick={() => selectTrace("valid")}
            >
              <span className={styles.switchDot} aria-hidden="true" />
              &ldquo;Buy milk&rdquo; submit
            </button>
          </div>
        </div>

        <div className={styles.stage}>
          {/* Left: Authentic Recorded App Preview */}
          <div className={styles.previewCol}>
            <div className={styles.appFrame}>
              <div className={styles.appChrome}>
                <span>RECORDED PREVIEW</span>
                <span>{trace.inputDisplay}</span>
              </div>
              <div className={styles.appImgWrap}>
                <Image
                  src={LIVE_DEMO_META.screenshot}
                  alt="Recorded preview of the Vite and Express todo demo app highlighting the Add todo button"
                  width={640}
                  height={500}
                  unoptimized
                  className={styles.appImg}
                />
                <div
                  aria-hidden="true"
                  className={`${styles.btnHighlight} ${
                    isEmpty ? styles.btnHighlightEmpty : styles.btnHighlightValid
                  }`}
                />
              </div>
            </div>

            <div className={styles.outcomeStrip}>
              <div>
                <div className={styles.metricLabel}>Network</div>
                <div
                  className={`${styles.metricValue} ${
                    isEmpty ? styles.metricValueStopped : styles.metricValueCitron
                  }`}
                >
                  {trace.httpSummary}
                </div>
              </div>
              <div>
                <div className={styles.metricLabel}>Server path</div>
                <div className={styles.metricValue}>{trace.serverSummary}</div>
              </div>
            </div>

            <p className={styles.outcomeNote}>{trace.outcomeSummary}</p>
          </div>

          {/* Right: Connected 5-Stage Path & Line-Highlighted Source */}
          <div className={styles.traceCol}>
            <div className={styles.traceMeta}>
              <span
                className={`${styles.outcomeBadge} ${
                  isEmpty ? styles.badgeStopped : styles.badgePersisted
                }`}
              >
                {trace.outcomeBadge}
              </span>
              <span className={styles.traceId}>
                trace {trace.recordingTraceId.slice(0, 8)} · source: recording.json
              </span>
            </div>

            <ol
              className={styles.rail}
              aria-label="Execution stages"
              style={{ listStyle: "none", margin: 0, padding: 0 }}
            >
              <li
                className={styles.railProgress}
                style={{ width: railWidth, backgroundColor: railColor }}
                aria-hidden="true"
              />
              {trace.stages.map((st, idx) => {
                const isSelected = idx === stageIdx;
                const nodeClass = [
                  styles.nodeRing,
                  st.status === "stopped"
                    ? styles.nodeActiveStopped
                    : st.status === "skipped"
                      ? styles.nodeSkipped
                      : st.layer === "client"
                        ? styles.nodeActiveClient
                        : styles.nodeActiveCitron,
                  isSelected
                    ? st.status === "stopped"
                      ? styles.nodeSelectedStopped
                      : styles.nodeSelected
                    : "",
                ]
                  .filter(Boolean)
                  .join(" ");

                return (
                  <li key={st.id} style={{ display: "flex", minWidth: 0 }}>
                    <button
                      type="button"
                      aria-pressed={isSelected}
                      className={styles.stageBtn}
                      style={{ width: "100%" }}
                      onClick={() => {
                        setStageIdx(idx);
                        setAnnouncement(st.title);
                      }}
                    >
                      <span className={nodeClass} aria-hidden="true">
                        {st.status === "stopped" ? "×" : st.status === "skipped" ? "–" : idx + 1}
                      </span>
                      <span className={styles.stageText}>
                        <span
                          className={`${styles.stageLabel} ${
                            st.status === "skipped" ? styles.stageLabelSkipped : ""
                          }`}
                        >
                          {st.label}
                        </span>
                        <span className={styles.stageLayerTag}>
                          {LAYER_LABELS[st.layer]}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>

            <div className={styles.inspector}>
              <div className={styles.inspectorHead}>
                <h3 className={styles.inspectorTitle}>{activeStage.title}</h3>
                {activeStage.file && (
                  <span
                    className={`${styles.inspectorFile} ${
                      activeStage.status === "stopped" ? styles.inspectorFileStopped : ""
                    }`}
                  >
                    {activeStage.file}
                    {activeStage.line ? `:${activeStage.line}` : ""}
                  </span>
                )}
              </div>

              <p className={styles.inspectorSummary}>{activeStage.summary}</p>

              {activeStage.excerpt ? (
                <pre className={styles.codeBlock}>
                  <code>
                    {activeStage.excerpt.map((cl) => (
                      <div
                        key={cl.line}
                        className={`${styles.codeLine} ${
                          cl.highlight
                            ? activeStage.status === "stopped"
                              ? styles.codeLineHlStopped
                              : styles.codeLineHlCitron
                            : ""
                        }`}
                      >
                        <span className={styles.codeLineNum}>{cl.line}</span>
                        <span>{cl.text}</span>
                      </div>
                    ))}
                  </code>
                </pre>
              ) : (
                <div className={styles.skippedNotice}>
                  {activeStage.detail} — no code executed at this stage.
                </div>
              )}

              <div className={styles.detailMeta}>{activeStage.detail}</div>
            </div>
          </div>
        </div>

        <div className={styles.footnote}>
          <span>
            Recorded session from a Vite + Express todo demo ({LIVE_DEMO_META.repo}, persisted
            to a local JSON file <code style={{ color: "#b5b6b0" }}>server/data.json</code>—not
            an SQL database). Data extracted directly from{" "}
            <code style={{ color: "#b5b6b0" }}>{LIVE_DEMO_META.sourceFile}</code>.
          </span>
          <span>
            Actual Live X-ray execution requires sign-in, a supported GitHub repository, and
            sandbox availability. Uploaded ZIP archives are excluded from live execution.
          </span>
        </div>
      </div>
    </section>
  );
}
