import { useCallback, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useI18n } from "../i18n";
import type { MessageKey } from "../i18n/messages";
import { BrainCircuit, Play, RotateCcw, CheckCircle2, AlertCircle, Zap, GitBranch, Info, ListTree, Workflow, History, Pencil, Plus, Trash2, Database } from "lucide-react";
import { DecisionChainHandoff } from "./DecisionChainHandoff";

const TEMPLATES: { labelKey: MessageKey; textKey: MessageKey }[] = [
  { labelKey: "reason.order", textKey: "reason.sampleOrder" },
];

type DecisionOption = {
  label: string;
  detail?: string;
  assumption?: string;
};

type ReasoningTurn = {
  question: string;
  answer?: string;
  reason?: string;
  chosenOption?: string;
  inferredFacts?: string[];
};

type ReasoningNodeDataColumn = {
  key: string;
  title: string;
  type?: string;
};

type ReasoningNodeDataItem = {
  node_id: string;
  node_label?: string;
  source?: string;
  view_id?: string;
  view_label?: string;
  columns: ReasoningNodeDataColumn[];
  rows: Record<string, unknown>[];
  row_count: number;
  limit: number;
  truncated?: boolean;
  prompt_row_count?: number;
  prompt_truncated?: boolean;
  error?: string;
};

type ReasoningResult = {
  facts?: string[];
  rules?: string[];
  inferred_facts?: string[];
  answer?: string;
  reason?: string;
  rules_fired?: number;
  added_edges?: number;
  mutated?: boolean;
  options?: DecisionOption[];
  ontology_facts?: string[];
  ontology_rules?: string[];
  ontology_inferred?: string[];
  model_inferred?: string[];
  rejected_facts?: string[];
  node_data?: ReasoningNodeDataItem[];
};

const HISTORY_KEY = "semantica.reasoning.history";
const HISTORY_LIMIT = 40;

type ReasoningHistoryEntry = {
  id: string;
  createdAt: string;
  text: string;
  name?: string;
  nameLocked?: boolean;
  applyToGraph: boolean;
  useGraphFacts: boolean;
  useOntology?: boolean;
  turns?: ReasoningTurn[];
  result?: ReasoningResult;
};

function isTurn(value: unknown): value is ReasoningTurn {
  return !!value && typeof value === "object" && typeof (value as ReasoningTurn).question === "string";
}

function isHistoryEntry(value: unknown): value is ReasoningHistoryEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as ReasoningHistoryEntry;
  return typeof entry.id === "string"
    && typeof entry.createdAt === "string"
    && typeof entry.text === "string"
    && (entry.name === undefined || typeof entry.name === "string")
    && (entry.nameLocked === undefined || typeof entry.nameLocked === "boolean")
    && typeof entry.applyToGraph === "boolean"
    && typeof entry.useGraphFacts === "boolean"
    && (entry.useOntology === undefined || typeof entry.useOntology === "boolean")
    && (entry.turns === undefined || (Array.isArray(entry.turns) && entry.turns.every(isTurn)))
    && (entry.result === undefined || (!!entry.result && typeof entry.result === "object"));
}

function readHistory(): ReasoningHistoryEntry[] {
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isHistoryEntry).slice(0, HISTORY_LIMIT) : [];
  } catch {
    return [];
  }
}

function writeHistory(entries: ReasoningHistoryEntry[]) {
  try {
    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(entries.slice(0, HISTORY_LIMIT)));
  } catch {
    // Private mode or a full quota should not block the current result.
  }
}

function formatRunTime(iso: string, locale: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function historyTitle(text: string) {
  const line = text.trim().split("\n")[0] ?? "";
  return line || "";
}

function displayName(entry: ReasoningHistoryEntry, fallback: string) {
  return entry.name?.trim() || historyTitle(entry.text) || fallback;
}

const historyActionStyle: CSSProperties = {
  flexShrink: 0,
  width: 28,
  height: 28,
  display: "grid",
  placeItems: "center",
  borderRadius: 8,
  border: "1px solid transparent",
  background: "transparent",
  color: "var(--ws-text-dim)",
  cursor: "pointer",
};

function ToggleRow({ checked, onChange, title, help }: { checked: boolean; onChange: (value: boolean) => void; title: string; help: string }) {
  return (
    <label style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer", padding: "10px 12px", borderRadius: "var(--ws-radius-sm)", border: "1px solid var(--ws-border)", background: checked ? "var(--ws-green-soft)" : "var(--ws-surface)" }}>
      <div style={{ position: "relative", width: 36, height: 20, flexShrink: 0 }}>
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          style={{ opacity: 0, position: "absolute", inset: 0, cursor: "pointer", margin: 0 }}
        />
        <div style={{ position: "absolute", inset: 0, borderRadius: 999, background: checked ? "var(--ws-green)" : "rgba(255,255,255,0.12)", transition: "background 180ms ease" }} />
        <div style={{ position: "absolute", top: 3, left: checked ? 19 : 3, width: 14, height: 14, borderRadius: 999, background: "#fff", transition: "left 180ms ease", boxShadow: "0 1px 4px rgba(0,0,0,0.4)" }} />
      </div>
      <div>
        <div style={{ fontSize: 13, fontWeight: 700, color: checked ? "#6ee7b7" : "var(--ws-text-muted)" }}>{title}</div>
        <div style={{ fontSize: 11, color: "var(--ws-text-dim)" }}>{help}</div>
      </div>
    </label>
  );
}

const DATA_SOURCE_LABELS: Record<string, MessageKey> = {
  sql: "reason.nodeDataSource.sql",
  cube: "reason.nodeDataSource.cube",
};

function formatDataCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

const dataTableWrapStyle: CSSProperties = {
  maxHeight: 240,
  overflow: "auto",
  border: "1px solid var(--ws-border)",
  borderRadius: "var(--ws-radius-sm)",
};

const dataTableStyle: CSSProperties = {
  width: "100%",
  borderCollapse: "collapse",
  fontSize: 12,
};

const dataHeadCellStyle: CSSProperties = {
  position: "sticky",
  top: 0,
  background: "var(--ws-facet)",
  color: "var(--ws-text-dim)",
  textAlign: "left",
  fontWeight: 700,
  padding: "6px 10px",
  whiteSpace: "nowrap",
  borderBottom: "1px solid var(--ws-border)",
};

const dataCellStyle: CSSProperties = {
  color: "var(--ws-text)",
  padding: "6px 10px",
  whiteSpace: "nowrap",
  borderBottom: "1px solid var(--ws-border)",
  fontFamily: "'JetBrains Mono','Fira Code',monospace",
  fontSize: 11,
};

function NodeDataResults({ items, live }: { items: ReasoningNodeDataItem[]; live?: boolean }) {
  const { t } = useI18n();
  if (items.length === 0) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <div className="ws-eyebrow" style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <Database size={11} />
          {t("reason.nodeData")}
        </div>
        <span className="ws-pill ws-pill--mono">{t("reason.nodeDataCount", { count: items.length })}</span>
        {live ? <span className="ws-pill ws-pill--accent">{t("reason.nodeDataLive")}</span> : null}
      </div>
      {items.map((item, idx) => {
        const sourceKey = DATA_SOURCE_LABELS[item.source ?? "sql"];
        const caption = item.view_label && item.view_label !== item.node_label ? item.view_label : "";
        return (
          <details
            key={`${item.node_id}-${item.view_id ?? idx}`}
            open
            style={{ borderRadius: "var(--ws-radius-sm)", background: "var(--ws-surface)", border: "1px solid var(--ws-border)", padding: "10px 12px" }}
          >
            <summary style={{ cursor: "pointer", display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", listStyle: "none" }}>
              <span style={{ fontSize: 13, fontWeight: 700, color: "var(--ws-text)" }}>
                {item.node_label || item.node_id}
              </span>
              {caption ? (
                <span style={{ fontSize: 12, color: "var(--ws-text-muted)" }}>{caption}</span>
              ) : null}
              <span className="ws-pill ws-pill--mono">
                {sourceKey ? t(sourceKey) : (item.source || "SQL")}
              </span>
              {!item.error ? (
                <span className="ws-pill ws-pill--mono">
                  {t("reason.nodeDataRows", { count: item.row_count })}
                </span>
              ) : null}
              {!item.error && item.truncated ? (
                <span className="ws-pill ws-pill--mono">
                  {t("reason.nodeDataMore", { limit: item.limit })}
                </span>
              ) : null}
              {!item.error && item.prompt_truncated ? (
                <span className="ws-pill ws-pill--accent">
                  {t("reason.nodeDataTruncated", { promptCount: item.prompt_row_count ?? 0 })}
                </span>
              ) : null}
            </summary>
            <div style={{ marginTop: 10 }}>
              {item.error ? (
                <div style={{ color: "#fca5a5", fontSize: 12, lineHeight: 1.5, wordBreak: "break-word" }}>
                  {t("reason.nodeDataFailed", { error: item.error })}
                </div>
              ) : item.rows.length === 0 ? (
                <div style={{ color: "var(--ws-text-dim)", fontSize: 12 }}>{t("reason.nodeDataEmpty")}</div>
              ) : (
                <div style={dataTableWrapStyle}>
                  <table style={dataTableStyle}>
                    <thead>
                      <tr>
                        {item.columns.map((column) => (
                          <th key={column.key} style={dataHeadCellStyle} title={column.key}>{column.title}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {item.rows.map((row, rowIndex) => (
                        <tr key={rowIndex}>
                          {item.columns.map((column) => (
                            <td key={column.key} style={dataCellStyle}>{formatDataCell(row[column.key])}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </details>
        );
      })}
    </div>
  );
}

function StatementList({ title, icon, items, accent }: { title: string; icon: ReactNode; items: string[]; accent?: boolean }) {
  if (items.length === 0) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div className="ws-eyebrow" style={{ display: "flex", alignItems: "center", gap: 6 }}>{icon}{title}</div>
      {items.map((item, i) => (
        <div key={`${item}-${i}`} style={{ display: "flex", alignItems: "flex-start", gap: 10, padding: "12px 14px", borderRadius: "var(--ws-radius-sm)", background: "var(--ws-surface)", border: "1px solid var(--ws-border)" }}>
          {accent && (
            <div style={{ width: 20, height: 20, borderRadius: 6, background: "var(--ws-green-soft)", border: "1px solid rgba(76,195,138,0.28)", display: "grid", placeItems: "center", flexShrink: 0, marginTop: 1 }}>
              <CheckCircle2 size={11} color="var(--ws-green)" />
            </div>
          )}
          <code style={{ fontFamily: "'JetBrains Mono','Fira Code',monospace", fontSize: 12, color: accent ? "var(--ws-text)" : "var(--ws-text-muted)", lineHeight: 1.6, wordBreak: "break-all" }}>{item}</code>
        </div>
      ))}
    </div>
  );
}

export function ReasoningWorkspace() {
  const { locale, t } = useI18n();
  const queryClient = useQueryClient();
  const [text, setText] = useState(() => t("reason.sampleOrder"));
  const [applyToGraph, setApplyToGraph] = useState(false);
  const [useGraphFacts, setUseGraphFacts] = useState(true);
  const [useOntology, setUseOntology] = useState(true);
  const [turns, setTurns] = useState<ReasoningTurn[]>([]);
  const [result, setResult] = useState<ReasoningResult | null>(null);
  const [liveNodeData, setLiveNodeData] = useState<ReasoningNodeDataItem[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [error, setError] = useState("");
  const [handoff, setHandoff] = useState<"off" | "play" | "done">("off");
  const [runId, setRunId] = useState(0);
  const [history, setHistory] = useState<ReasoningHistoryEntry[]>(() => readHistory());
  const [activeHistoryId, setActiveHistoryId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const renamingIdRef = useRef<string | null>(null);
  renamingIdRef.current = renamingId;
  const runToken = useRef(0);
  const titleToken = useRef(0);
  const pendingTitle = useRef<{ id: string; title: string } | null>(null);
  const textRef = useRef(text);
  textRef.current = text;
  const historyRef = useRef(history);
  historyRef.current = history;
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  const useOntologyRef = useRef(useOntology);
  useOntologyRef.current = useOntology;
  const activeHistoryIdRef = useRef(activeHistoryId);
  activeHistoryIdRef.current = activeHistoryId;

  const finishHandoff = useCallback((id: number, flew: boolean) => {
    if (id !== runToken.current) return;
    if (flew) window.dispatchEvent(new CustomEvent("semantica:decision-landed"));
    setHandoff("done");
  }, []);

  function writeEntries(entries: ReasoningHistoryEntry[]) {
    const next = entries.slice(0, HISTORY_LIMIT);
    writeHistory(next);
    return next;
  }

  function applyQuestion(value: string, sessionId = activeHistoryIdRef.current) {
    setText(value);
    if (!sessionId) return;
    setHistory((current) => writeEntries(current.map((entry) => {
      if (entry.id !== sessionId) return entry;
      if (entry.nameLocked) return { ...entry, text: value };
      const line = historyTitle(value);
      return { ...entry, text: value, name: line || undefined };
    })));
  }

  async function handleRun(input?: { text?: string; priorTurns?: ReasoningTurn[]; chosen?: DecisionOption }) {
    const token = runToken.current + 1;
    runToken.current = token;
    setRunId(token);
    const requestText = (input?.text ?? textRef.current).trim();
    const requestTurns = input?.priorTurns ?? turnsRef.current;
    const requestApply = applyToGraph;
    const requestGraph = useGraphFacts;
    const requestOntology = useOntologyRef.current;
    const requestId = activeHistoryIdRef.current || crypto.randomUUID();
    setTurns(requestTurns);
    if (input?.text !== undefined) setText(input.text);
    const nameLocked = historyRef.current.find((entry) => entry.id === requestId)?.nameLocked;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!nameLocked && requestText && requestTurns.length === 0) {
      const titleRequest = titleToken.current + 1;
      titleToken.current = titleRequest;
      void fetch("/api/reason/title", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: requestText }),
      }).then(async (titleResponse) => {
        if (titleRequest !== titleToken.current || !titleResponse.ok) return;
        const payload = await titleResponse.json() as { title?: unknown };
        const title = typeof payload.title === "string" ? payload.title.trim() : "";
        if (!title) return;
        pendingTitle.current = { id: requestId, title };
        setHistory((current) => {
          if (!current.some((entry) => entry.id === requestId)) return current;
          return writeEntries(current.map((entry) => (
            entry.id === requestId && !entry.nameLocked ? { ...entry, name: title } : entry
          )));
        });
      }).catch(() => undefined);
    }
    setIsRunning(true);
    setError("");
    setResult(null);
    setLiveNodeData([]);
    setHandoff(reduceMotion ? "off" : "play");
    try {
      const response = await fetch("/api/reason/natural/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: requestText,
          apply_to_graph: requestApply,
          use_graph_facts: requestGraph,
          use_ontology: requestOntology,
          chosen_option: input?.chosen?.label ?? "",
          chosen_assumption: input?.chosen?.assumption ?? "",
          turns: requestTurns.map((turn) => ({
            question: turn.question,
            answer: turn.answer ?? "",
            chosen_option: turn.chosenOption ?? "",
            inferred_facts: turn.inferredFacts ?? [],
          })),
        }),
      });
      if (token !== runToken.current) return;
      if (!response.ok) {
        const errBody = await response.json().catch(() => ({})) as { detail?: unknown };
        if (response.status === 503) throw new Error(t("reason.llmMissing"));
        if (response.status === 502) throw new Error(t("reason.llmFailed", { detail: String(errBody.detail ?? "") }));
        throw new Error(typeof errBody.detail === "string" ? errBody.detail : `Status ${response.status}`);
      }

      let data: ReasoningResult | null = null;
      let streamError: Error | null = null;

      const handleEvent = (raw: string) => {
        const trimmed = raw.trim();
        if (!trimmed) return;
        const event = JSON.parse(trimmed) as {
          type?: string;
          node_data?: ReasoningNodeDataItem[];
          result?: ReasoningResult;
          status?: number;
          detail?: unknown;
        };
        const handlers: Record<string, () => void> = {
          node_data: () => {
            if (Array.isArray(event.node_data)) setLiveNodeData(event.node_data);
          },
          result: () => {
            if (event.result) data = event.result;
          },
          error: () => {
            const detail = typeof event.detail === "string" ? event.detail : String(event.detail ?? "");
            if (event.status === 503) streamError = new Error(t("reason.llmMissing"));
            else if (event.status === 502) streamError = new Error(t("reason.llmFailed", { detail }));
            else streamError = new Error(detail || `Status ${event.status ?? 500}`);
          },
        };
        handlers[event.type ?? ""]?.();
      };

      if (response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (token !== runToken.current) {
            void reader.cancel();
            return;
          }
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) handleEvent(line);
        }
        buffer += decoder.decode();
        if (buffer.trim()) handleEvent(buffer);
      } else {
        const textBody = await response.text();
        for (const line of textBody.split("\n")) handleEvent(line);
      }

      if (token !== runToken.current) return;
      if (streamError) throw streamError;
      if (!data) throw new Error("Reasoning finished without a result.");
      const finalData: ReasoningResult = data;
      const entry: ReasoningHistoryEntry = {
        id: requestId,
        createdAt: new Date().toISOString(),
        text: requestText,
        applyToGraph: requestApply,
        useGraphFacts: requestGraph,
        useOntology: requestOntology,
        turns: requestTurns,
        result: finalData,
      };
      setHistory((current) => {
        const previous = current.find((item) => item.id === entry.id);
        const titled = pendingTitle.current?.id === entry.id ? pendingTitle.current.title : "";
        const saved = previous
          ? {
              ...previous,
              text: entry.text,
              applyToGraph: entry.applyToGraph,
              useGraphFacts: entry.useGraphFacts,
              useOntology: entry.useOntology,
              turns: requestTurns,
              result: finalData,
              ...(titled && !previous.nameLocked ? { name: titled } : {}),
            }
          : { ...entry, ...(titled ? { name: titled } : {}) };
        const next = [saved, ...current.filter((item) => item.id !== saved.id)];
        return writeEntries(next);
      });
      if (textRef.current.trim() === entry.text) setActiveHistoryId(entry.id);
      setResult(finalData);
      setLiveNodeData(finalData.node_data ?? []);
      if (reduceMotion) setHandoff("done");
      if (finalData.mutated) queryClient.invalidateQueries({ queryKey: ["graph", "full-load"] });
    } catch (e) {
      if (token !== runToken.current) return;
      setHandoff("off");
      setError(e instanceof Error ? e.message : "Reasoning failed");
    } finally {
      if (token === runToken.current) setIsRunning(false);
    }
  }

  function chooseOption(option: DecisionOption) {
    const question = textRef.current.trim();
    if (!question || !result) return;
    const priorTurns: ReasoningTurn[] = [
      ...turnsRef.current,
      {
        question,
        answer: result.answer,
        reason: result.reason,
        chosenOption: option.label,
        inferredFacts: result.inferred_facts ?? [],
      },
    ];
    void handleRun({ text: option.label, priorTurns, chosen: option });
  }

  function startNewSession() {
    const entry: ReasoningHistoryEntry = {
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      text: "",
      applyToGraph,
      useGraphFacts,
      useOntology,
      turns: [],
    };
    runToken.current += 1;
    titleToken.current += 1;
    setRunId(runToken.current);
    setText("");
    setTurns([]);
    setResult(null);
    setLiveNodeData([]);
    setError("");
    setIsRunning(false);
    setHandoff("off");
    setActiveHistoryId(entry.id);
    renamingIdRef.current = null;
    setRenamingId(null);
    setHistory((current) => writeEntries([entry, ...current]));
  }

  function loadText(value: string) {
    runToken.current += 1;
    setRunId(runToken.current);
    setResult(null);
    setLiveNodeData([]);
    setError("");
    setIsRunning(false);
    setHandoff("off");
    setTurns([]);
    const sessionId = activeHistoryIdRef.current;
    const session = historyRef.current.find((entry) => entry.id === sessionId);
    if (session && !session.result) {
      applyQuestion(value, session.id);
      return;
    }
    setText(value);
    setActiveHistoryId(null);
  }

  function loadHistory(entry: ReasoningHistoryEntry) {
    runToken.current += 1;
    titleToken.current += 1;
    setRunId(runToken.current);
    setText(entry.text);
    setApplyToGraph(entry.applyToGraph);
    setUseGraphFacts(entry.useGraphFacts);
    setUseOntology(entry.useOntology ?? false);
    setTurns(entry.turns ?? []);
    setResult(entry.result ?? null);
    setLiveNodeData(entry.result?.node_data ?? []);
    setError("");
    setIsRunning(false);
    setHandoff(entry.result ? "done" : "off");
    setActiveHistoryId(entry.id);
  }

  function removeHistory(id: string) {
    setHistory((current) => {
      const next = current.filter((entry) => entry.id !== id);
      writeHistory(next);
      return next;
    });
    setActiveHistoryId((current) => (current === id ? null : current));
    if (renamingIdRef.current === id) {
      renamingIdRef.current = null;
      setRenamingId(null);
    }
  }

  function startRename(entry: ReasoningHistoryEntry) {
    renamingIdRef.current = entry.id;
    setRenamingId(entry.id);
    setRenameDraft(displayName(entry, t("reason.historyNew")));
  }

  function commitRename(id: string) {
    if (renamingIdRef.current !== id) return;
    const nextName = renameDraft.trim();
    renamingIdRef.current = null;
    setRenamingId(null);
    setHistory((current) => writeEntries(current.map((entry) => {
      if (entry.id !== id) return entry;
      if (!nextName || nextName === historyTitle(entry.text)) {
        const { name: _name, nameLocked: _locked, ...rest } = entry;
        return rest;
      }
      return { ...entry, name: nextName, nameLocked: true };
    })));
  }

  const sequenceBusy = isRunning || handoff === "play";

  const hasSplit = !!result && (result.model_inferred !== undefined || result.ontology_inferred !== undefined);
  const modelInferred = hasSplit ? (result?.model_inferred ?? []) : (result?.inferred_facts ?? []);
  const ontologyInferred = result?.ontology_inferred ?? [];
  const rejected = result?.rejected_facts ?? [];
  const options = result?.options ?? [];
  const queriedNodeData = result?.node_data ?? liveNodeData;

  return (
    <div className="ws-page" style={{ flexDirection: "row" }}>
      <div className="ws-sidebar" style={{ width: 268 }}>
        <div className="ws-sidebar-header">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <div style={{ width: 30, height: 30, borderRadius: 9, background: "var(--ws-accent-soft)", border: "1px solid var(--ws-border-strong)", display: "grid", placeItems: "center", color: "var(--ws-accent)", flexShrink: 0 }}>
              <History size={15} />
            </div>
            <div style={{ color: "var(--ws-text)", fontSize: 14, fontWeight: 700 }}>{t("reason.history")}</div>
            {history.length > 0 ? (
              <span className="ws-pill ws-pill--mono" style={{ marginLeft: "auto" }}>{history.length}</span>
            ) : null}
          </div>
        </div>
        <div className="ws-sidebar-body">
          <button
            type="button"
            className="ws-btn ws-btn--ghost"
            onClick={startNewSession}
            style={{ width: "100%", justifyContent: "center", marginBottom: 8 }}
          >
            <Plus size={14} />
            {t("reason.historyNew")}
          </button>
          {history.length === 0 ? (
            <div className="ws-empty" style={{ padding: "28px 8px" }}>
              <div className="ws-empty-title">{t("reason.historyEmpty")}</div>
              <div className="ws-empty-body">{t("reason.historyEmptyHelp")}</div>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              {history.map((entry) => {
                const active = entry.id === activeHistoryId;
                return (
                  <div
                    key={entry.id}
                    className={`ws-list-item${active ? " ws-list-item--active" : ""}`}
                    style={{ display: "flex", alignItems: "center", gap: 4, padding: "6px 6px 6px 12px" }}
                  >
                    {renamingId === entry.id ? (
                      <input
                        aria-label={t("reason.historyRename")}
                        value={renameDraft}
                        autoFocus
                        onChange={(event) => setRenameDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            commitRename(entry.id);
                          }
                          if (event.key === "Escape") {
                            event.preventDefault();
                            renamingIdRef.current = null;
                            setRenamingId(null);
                          }
                        }}
                        onBlur={() => commitRename(entry.id)}
                        style={{ flex: 1, minWidth: 0, fontSize: 12, fontWeight: 700, color: "var(--ws-text)", background: "var(--ws-surface)", border: "1px solid var(--ws-border-strong)", borderRadius: 8, padding: "6px 8px" }}
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => loadHistory(entry)}
                        style={{ flex: 1, minWidth: 0, textAlign: "left", background: "transparent", border: 0, color: "inherit", cursor: "pointer", padding: "4px 0" }}
                      >
                        <div style={{ fontWeight: 700, fontSize: 12, marginBottom: 4, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: active ? "#e8f6ff" : "var(--ws-text)" }}>
                          {displayName(entry, t("reason.historyNew"))}
                        </div>
                        <div style={{ fontSize: 10, color: "var(--ws-text-dim)" }}>{formatRunTime(entry.createdAt, locale)}</div>
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label={t("reason.historyRename")}
                      title={t("reason.historyRename")}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => (renamingId === entry.id ? commitRename(entry.id) : startRename(entry))}
                      style={historyActionStyle}
                    >
                      <Pencil size={13} />
                    </button>
                    <button
                      type="button"
                      aria-label={t("reason.historyDelete")}
                      title={t("reason.historyDelete")}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => removeHistory(entry.id)}
                      style={historyActionStyle}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* ── Left: Input panel ── */}
      <div style={{ width: 480, flexShrink: 0, display: "flex", flexDirection: "column", borderRight: "1px solid var(--ws-border)", overflow: "hidden" }}>
        {/* Header */}
        <div style={{ padding: "18px 20px 14px", borderBottom: "1px solid var(--ws-border)", flexShrink: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 2 }}>
            <div style={{ width: 32, height: 32, borderRadius: 10, background: "var(--ws-accent-soft)", border: "1px solid var(--ws-border-strong)", display: "grid", placeItems: "center", color: "var(--ws-accent)", flexShrink: 0 }}>
              <BrainCircuit size={16} />
            </div>
            <div>
              <div className="ws-eyebrow" style={{ marginBottom: 2 }}>{t("reason.kicker")}</div>
              <div style={{ color: "var(--ws-text)", fontWeight: 700, fontSize: 15, lineHeight: 1 }}>{t("reason.title")}</div>
            </div>
          </div>
        </div>

        {/* Templates */}
        <div style={{ padding: "12px 16px 10px", borderBottom: "1px solid var(--ws-border)", flexShrink: 0 }}>
          <div className="ws-eyebrow" style={{ marginBottom: 8 }}>{t("reason.templates")}</div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {TEMPLATES.map((template) => (
              <button key={template.labelKey} className="ws-btn ws-btn--ghost" style={{ padding: "5px 10px", fontSize: 11 }} onClick={() => loadText(t(template.textKey))}>
                {t(template.labelKey)}
              </button>
            ))}
          </div>
        </div>

        {/* Input area */}
        <div className="ws-scroll ws-padded" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {turns.length > 0 ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {turns.map((turn, index) => (
                <div key={`${turn.question}-${index}`} style={{ padding: "10px 12px", borderRadius: "var(--ws-radius-sm)", border: "1px solid var(--ws-border)", background: "var(--ws-surface)", display: "flex", flexDirection: "column", gap: 4 }}>
                  <div className="ws-eyebrow">{t("reason.turn", { index: index + 1 })}</div>
                  <div style={{ color: "var(--ws-text)", fontSize: 13, lineHeight: 1.5 }}>{turn.question}</div>
                  {turn.answer ? <div style={{ color: "var(--ws-text-muted)", fontSize: 12, lineHeight: 1.5 }}>{turn.answer}</div> : null}
                  {turn.chosenOption ? <div style={{ color: "#6ee7b7", fontSize: 12 }}>{t("reason.chosen", { option: turn.chosenOption })}</div> : null}
                </div>
              ))}
            </div>
          ) : null}

          <div>
            <label className="ws-label">{t("reason.input")}</label>
            <div className="ws-body" style={{ marginBottom: 8 }}>{t("reason.inputHelp")}</div>
            <textarea
              className="ws-textarea"
              value={text}
              onChange={(e) => applyQuestion(e.target.value)}
              placeholder={t("reason.inputPlaceholder")}
              rows={10}
              maxLength={8000}
            />
          </div>

          <ToggleRow checked={useOntology} onChange={(value) => {
            setUseOntology(value);
            const sessionId = activeHistoryIdRef.current;
            if (!sessionId) return;
            setHistory((current) => writeEntries(current.map((entry) => entry.id === sessionId ? { ...entry, useOntology: value } : entry)));
          }} title={t("reason.useOntology")} help={t("reason.useOntologyHelp")} />
          <ToggleRow checked={useGraphFacts} onChange={(value) => {
            setUseGraphFacts(value);
            const sessionId = activeHistoryIdRef.current;
            if (!sessionId) return;
            setHistory((current) => writeEntries(current.map((entry) => entry.id === sessionId ? { ...entry, useGraphFacts: value } : entry)));
          }} title={t("reason.useGraph")} help={t("reason.useGraphHelp")} />
          <ToggleRow checked={applyToGraph} onChange={(value) => {
            setApplyToGraph(value);
            const sessionId = activeHistoryIdRef.current;
            if (!sessionId) return;
            setHistory((current) => writeEntries(current.map((entry) => entry.id === sessionId ? { ...entry, applyToGraph: value } : entry)));
          }} title={t("reason.write")} help={t("reason.writeHelp")} />

          {/* Actions */}
          <div style={{ display: "flex", gap: 8 }}>
            <button
              className="ws-btn ws-btn--primary"
              onClick={() => void handleRun()}
              disabled={sequenceBusy || !text.trim()}
              style={{ flex: 1, justifyContent: "center" }}
            >
              {sequenceBusy
                ? <><span className="ws-spin" style={{ display: "inline-block" }}><Zap size={15} /></span>{t("reason.running")}</>
                : <><Play size={14} />{t("reason.run")}</>}
            </button>
            <button className="ws-btn ws-btn--ghost" onClick={() => loadText(t("reason.sampleOrder"))} title={t("reason.reset")}>
              <RotateCcw size={14} />
            </button>
          </div>
        </div>
      </div>

      {/* ── Right: Results panel ── */}
      <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
        <div style={{ padding: "18px 24px 14px", borderBottom: "1px solid var(--ws-border)", flexShrink: 0, display: "flex", alignItems: "center", gap: 10 }}>
          <div style={{ fontSize: 15, fontWeight: 700, color: "var(--ws-text)" }}>{t("reason.results")}</div>
          {result && handoff === "done" && (
            <div style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
              <span className="ws-pill ws-pill--accent">
                <Zap size={9} /> {t("reason.rulesFired", { count: result.rules_fired ?? 0 })}
              </span>
              <span className="ws-pill ws-pill--green">
                <GitBranch size={9} /> {t("reason.edgesAdded", { count: result.added_edges ?? 0 })}
              </span>
              {result.mutated
                ? <span className="ws-pill ws-pill--green">{t("reason.updated")}</span>
                : <span className="ws-pill ws-pill--mono">{t("reason.previewOnly")}</span>}
            </div>
          )}
        </div>

        {handoff === "play" ? (
          <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>
            <DecisionChainHandoff key={runId} runId={runId} source={result} onLanded={finishHandoff} />
            {liveNodeData.length > 0 ? (
              <div className="ws-scroll" style={{ flexShrink: 0, maxHeight: "46%", borderTop: "1px solid var(--ws-border)", padding: "14px 24px 20px" }}>
                <NodeDataResults items={liveNodeData} live={isRunning} />
              </div>
            ) : null}
          </div>
        ) : (
        <div className="ws-scroll ws-padded" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {error && (
            <div className="ws-animate-in" style={{ display: "flex", gap: 10, padding: "12px 14px", borderRadius: "var(--ws-radius-sm)", background: "var(--ws-red-soft)", border: "1px solid rgba(255,123,114,0.28)", color: "#fca5a5", fontSize: 13 }}>
              <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
              <div>{error}</div>
            </div>
          )}

          {isRunning && (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <NodeDataResults items={liveNodeData} live />
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {[1,2,3,4].map((i) => <div key={i} className="ws-skeleton" style={{ height: 52 }} />)}
              </div>
            </div>
          )}

          {!isRunning && error && liveNodeData.length > 0 ? (
            <NodeDataResults items={liveNodeData} />
          ) : null}

          {result && handoff === "done" && (
            <div className="ws-animate-in" style={{ display: "flex", flexDirection: "column", gap: 20 }}>
              {result.answer ? (
                <div style={{ padding: "16px 18px", borderRadius: "var(--ws-radius)", background: "var(--ws-green-soft)", border: "1px solid rgba(76,195,138,0.28)", display: "flex", flexDirection: "column", gap: 8 }}>
                  <div className="ws-eyebrow">{t("reason.verdict")}</div>
                  <div style={{ color: "var(--ws-text)", fontSize: 18, fontWeight: 700 }}>{result.answer}</div>
                  {result.reason ? (
                    <div style={{ color: "var(--ws-text-muted)", fontSize: 13, lineHeight: 1.6 }}>
                      <span style={{ color: "var(--ws-text)", fontWeight: 700 }}>{t("reason.why")} </span>
                      {result.reason}
                    </div>
                  ) : null}
                </div>
              ) : null}
              <NodeDataResults items={queriedNodeData} />
              {options.length > 0 ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <div className="ws-eyebrow">{t("reason.options")}</div>
                  <div className="ws-body">{t("reason.optionsHelp")}</div>
                  {options.map((option) => (
                    <button
                      key={option.label}
                      className="ws-btn ws-btn--ghost"
                      disabled={sequenceBusy}
                      onClick={() => chooseOption(option)}
                      style={{ justifyContent: "flex-start", textAlign: "left", height: "auto", padding: "10px 12px" }}
                    >
                      <span style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                        <span>{option.label}</span>
                        {option.detail ? <span style={{ color: "var(--ws-text-dim)", fontSize: 12, fontWeight: 500 }}>{option.detail}</span> : null}
                        {option.assumption ? <code style={{ color: "var(--ws-text-muted)", fontSize: 11 }}>{t("reason.assumption", { fact: option.assumption })}</code> : null}
                      </span>
                    </button>
                  ))}
                </div>
              ) : null}
              {modelInferred.length === 0 && ontologyInferred.length === 0 && !result.answer ? (
                <div className="ws-empty">
                  <div className="ws-empty-icon"><CheckCircle2 size={32} /></div>
                  <div className="ws-empty-title">{t("reason.complete")}</div>
                  <div className="ws-empty-body">{t("reason.none")}</div>
                </div>
              ) : (
                <StatementList title={t("reason.modelInferred")} icon={<CheckCircle2 size={11} />} items={modelInferred} accent />
              )}
              <StatementList title={t("reason.ontologyInferred")} icon={<CheckCircle2 size={11} />} items={ontologyInferred} accent />
              <StatementList title={t("reason.rejected")} icon={<AlertCircle size={11} />} items={rejected} />
              <StatementList title={t("reason.ontologyRules")} icon={<Workflow size={11} />} items={result.ontology_rules ?? []} />
              <StatementList title={t("reason.ontologyFacts")} icon={<ListTree size={11} />} items={result.ontology_facts ?? []} />
              <StatementList title={t("reason.rules")} icon={<Workflow size={11} />} items={result.rules ?? []} />
              <StatementList title={t("reason.facts")} icon={<ListTree size={11} />} items={result.facts ?? []} />
            </div>
          )}

          {!result && !isRunning && !error && (
            <div className="ws-empty">
              <div className="ws-empty-icon"><Info size={32} /></div>
              <div className="ws-empty-title">{t("reason.ready")}</div>
              <div className="ws-empty-body">{t("reason.readyHelp")}</div>
            </div>
          )}
        </div>
        )}
      </div>
    </div>
  );
}
