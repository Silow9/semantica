/**
 * src/workspaces/LineageWorkspace/LineageDiagram.tsx
 */
import { useEffect, useMemo, useState } from "react";
import { Link2 } from "lucide-react";
import {
  ReactFlow,
  Background,
  Controls,
  BaseEdge,
  EdgeLabelRenderer,
  Handle,
  Position,
  type EdgeProps,
  type Node,
} from "@xyflow/react";
import { useI18n } from "../../i18n";
import type { MessageKey } from "../../i18n/messages";
import { translateRelationType } from "../GraphWorkspace/graphTermLabels";
import { buildLineageElements, undirectedEdgeGeometry, type LineageApiEdge, type LineageApiNode, type LineageSide } from "./lineageLayout";
import "@xyflow/react/dist/style.css";

const THEME_CSS = `
  .lineage-flow.react-flow { background: transparent; }
  .lineage-flow .react-flow__node-entity {
    background: rgba(6,13,26,0.92);
    color: var(--ws-text, #ddeeff);
    border: 1px solid rgba(74,163,255,0.45);
    border-radius: 8px;
    padding: 8px 12px;
    font-size: 12px;
    box-shadow: 0 4px 16px rgba(0,0,0,0.4);
  }
  .lineage-flow .react-flow__node-entity.lineage-prov-agent { border-color: rgba(76, 195, 138, 0.7); }
  .lineage-flow .react-flow__node-entity.lineage-prov-activity { border-color: rgba(242, 182, 109, 0.75); }
  .lineage-flow .react-flow__node-entity.lineage-prov-entity { border-color: rgba(74, 163, 255, 0.55); }
  .lineage-entity-label {
    display: -webkit-box;
    overflow: hidden;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    white-space: pre-wrap;
    word-break: break-word;
    text-align: center;
  }
  .lineage-flow .react-flow__handle {
    opacity: 0;
    pointer-events: none;
  }
  .lineage-flow .react-flow__controls { background: rgba(6,13,26,0.9); border: 1px solid rgba(74,163,255,0.18); border-radius: 10px; }
  .lineage-flow .react-flow__controls-button { background: transparent; border-color: rgba(74,163,255,0.15); color: var(--ws-text-muted, #5a7a9a); }
  .lineage-flow .react-flow__controls-button:hover { background: rgba(74,163,255,0.1); color: var(--ws-text, #ddeeff); }
  .lineage-flow .react-flow__edgelabel-renderer { z-index: 1001; }
  .lineage-edge-label {
    position: absolute;
    z-index: 1;
    padding: 1px 6px;
    border-radius: 999px;
    background: rgba(6, 13, 26, 0.94);
    border: 1px solid rgba(88, 166, 255, 0.55);
    color: #d7e8ff;
    font-size: 11px;
    line-height: 1.35;
    white-space: nowrap;
    pointer-events: none;
  }
`;

const HANDLE_SIDES: Array<{ side: LineageSide; position: Position }> = [
  { side: "top", position: Position.Top },
  { side: "right", position: Position.Right },
  { side: "bottom", position: Position.Bottom },
  { side: "left", position: Position.Left },
];

const nodeTypes = {
  entity: ({ data }: { data: { label?: string } }) => (
    <>
      {HANDLE_SIDES.map(({ side, position }) => (
        <Handle key={`${side}-in`} id={`${side}-in`} type="target" position={position} />
      ))}
      <div className="lineage-entity-label" title={data.label}>{data.label}</div>
      {HANDLE_SIDES.map(({ side, position }) => (
        <Handle key={`${side}-out`} id={`${side}-out`} type="source" position={position} />
      ))}
    </>
  ),
};

function LineageEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  label,
  style,
  data,
}: EdgeProps) {
  const curve = typeof data?.curve === "number" ? data.curve : 0;
  const { path: edgePath, labelX, labelY } = undirectedEdgeGeometry(sourceX, sourceY, targetX, targetY, curve);
  const text = typeof label === "string" || typeof label === "number" ? String(label) : "";
  return (
    <>
      <BaseEdge id={id} path={edgePath} style={style} />
      {text ? (
        <EdgeLabelRenderer>
          <div
            className="lineage-edge-label nodrag nopan"
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
          >
            {text}
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </>
  );
}

const edgeTypes = { lineage: LineageEdge };

type LineagePayload = {
  nodes: LineageApiNode[];
  edges: LineageApiEdge[];
};

type LineageError =
  | { kind: "partial"; detail?: string }
  | { kind: "http"; status: number }
  | { kind: "nonJson" }
  | { kind: "failed" };

function formatLineageError(error: LineageError, t: (key: MessageKey, vars?: Record<string, string | number>) => string) {
  if (error.kind === "partial") {
    return error.detail || t("lineage.partial");
  }
  if (error.kind === "http") {
    return t("lineage.httpError", { status: error.status });
  }
  if (error.kind === "nonJson") {
    return t("lineage.nonJson");
  }
  return t("lineage.loadFailed");
}

export function LineageDiagram() {
  const { locale, t } = useI18n();
  const [payload, setPayload] = useState<LineagePayload | null>(null);
  const [searchId, setSearchId] = useState("");
  const [activeId, setActiveId] = useState("");
  const [error, setError] = useState<LineageError | null>(null);

  const elements = useMemo(() => {
    if (!payload) {
      return { nodes: [], edges: [] };
    }
    return buildLineageElements(
      payload.nodes,
      payload.edges,
      t,
      (label) => translateRelationType(label, locale),
    );
  }, [payload, t, locale]);

  const downloadReport = async (format: "json" | "markdown") => {
    if (!activeId) return;
    const response = await fetch(`/api/provenance/report?node_id=${encodeURIComponent(activeId)}&format=${format}`);
    if (!response.ok) {
      return;
    }
    const blob = await response.blob();
    const url = window.URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${activeId}_provenance.${format === "markdown" ? "md" : "json"}`;
    document.body.appendChild(anchor);
    anchor.click();
    window.URL.revokeObjectURL(url);
    document.body.removeChild(anchor);
  };

  const [prevActiveId, setPrevActiveId] = useState(activeId);
  if (activeId !== prevActiveId) {
    setPrevActiveId(activeId);
    setError(null);
    setPayload(null);
  }

  useEffect(() => {
    let ignore = false;
    if (!activeId) return;

    const fetchLineage = async () => {
      setError(null);
      try {
        const res = await fetch("/api/provenance?node_id=" + encodeURIComponent(activeId));

        if (!res.ok) {
          throw new Error(String(res.status));
        }

        const contentType = res.headers.get("content-type");
        if (!contentType || !contentType.includes("application/json")) {
          throw new Error("non-json");
        }

        const data = await res.json();
        if (res.status === 207) {
          setError({ kind: "partial", detail: typeof data.message === "string" ? data.message : undefined });
        }

        const nodes = Array.isArray(data.nodes) ? data.nodes : [];
        const edges = Array.isArray(data.edges) ? data.edges : [];
        if (!ignore) {
          setPayload({ nodes, edges });
        }
      } catch (err) {
        if (ignore) return;
        if (err instanceof Error && err.message === "non-json") {
          setError({ kind: "nonJson" });
          return;
        }
        if (err instanceof Error && /^\d+$/.test(err.message)) {
          setError({ kind: "http", status: Number(err.message) });
          return;
        }
        setError({ kind: "failed" });
      }
    };
    void fetchLineage();
    return () => { ignore = true; };
  }, [activeId]);

  const errorText = error ? formatLineageError(error, t) : "";

  return (
    <div style={{ width: "100%", height: "100%", position: "relative", background: "var(--ws-nested-bg)" }}>
      <style>{THEME_CSS}</style>

      {/* Toolbar */}
      <div style={{ position: "absolute", top: 14, left: 14, right: 14, zIndex: 10, display: "flex", gap: 8, alignItems: "center", background: "rgba(12,12,12,0.88)", backdropFilter: "blur(14px)", padding: "8px 12px", borderRadius: 12, border: "1px solid rgba(74,163,255,0.16)", boxShadow: "0 4px 20px rgba(0,0,0,0.4)" }}>
        <span className="ws-eyebrow" style={{ color: "var(--ws-accent, #4aa3ff)", marginRight: 4 }}>{t("lineage.title")}</span>
        <input
          className="ws-input"
          type="text"
          placeholder={t("lineage.placeholder")}
          value={searchId}
          onChange={(e) => setSearchId(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") setActiveId(searchId); }}
          style={{ width: 200, padding: "6px 10px", fontSize: 12 }}
        />
        <button className="ws-btn ws-btn--primary" style={{ padding: "6px 12px" }} onClick={() => setActiveId(searchId)}>
          {t("lineage.trace")}
        </button>
        <div style={{ flex: 1 }} />
        <button className="ws-btn ws-btn--ghost" style={{ padding: "6px 12px", fontSize: 11 }} disabled={!activeId} onClick={() => void downloadReport("json")}>
          {t("lineage.json")}
        </button>
        <button className="ws-btn ws-btn--ghost" style={{ padding: "6px 12px", fontSize: 11 }} disabled={!activeId} onClick={() => void downloadReport("markdown")}>
          {t("lineage.md")}
        </button>
      </div>

      {errorText ? (
        <div style={{ position: "absolute", top: 60, left: 14, right: 14, zIndex: 10, padding: 12, borderRadius: 14, color: "#ffb4c2", background: "rgba(255,157,175,0.1)", border: "1px solid rgba(255,157,175,0.18)" }}>
          {errorText}
        </div>
      ) : null}

      {activeId && payload ? (
        <div style={{ position: "absolute", top: 72, right: 0, bottom: 0, left: 0 }}>
          <ReactFlow
            key={activeId}
            className="lineage-flow"
            nodes={elements.nodes as Node[]}
            edges={elements.edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            fitView
            fitViewOptions={{ padding: 0.24 }}
            onInit={(instance) => {
              requestAnimationFrame(() => {
                void instance.fitView({ padding: 0.24 });
              });
            }}
            nodesConnectable={false}
          >
            <Background color="rgba(74,163,255,0.08)" gap={24} />
            <Controls />
          </ReactFlow>
        </div>
      ) : activeId && !error ? (
        <div className="ws-empty" style={{ height: "100%", paddingTop: 72 }}>
          <div className="ws-empty-body">{t("lineage.loading")}</div>
        </div>
      ) : activeId ? null : (
        <div className="ws-empty" style={{ height: "100%", paddingTop: 72 }}>
          <div className="ws-empty-icon"><Link2 size={36} color="var(--ws-accent)" /></div>
          <div className="ws-empty-title">{t("lineage.emptyTitle")}</div>
          <div className="ws-empty-body">{t("lineage.emptyHelp")}</div>
        </div>
      )}
    </div>
  );
}
