import { useState, type CSSProperties } from "react";
import { Loader2 } from "lucide-react";
import { useI18n } from "../../i18n";
import type { MessageKey } from "../../i18n/messages";
import { GRAPH_THEME } from "./graphTheme";

export const DATA_BINDING_PROPERTY = "data_binding";

type DataView = { id: string; label: string; query: Record<string, unknown> };
type DataBinding = { source?: string; views: DataView[] };
type Column = { key: string; title: string; type: string };
type ViewResult = { columns: Column[]; rows: Record<string, unknown>[]; row_count: number; limit: number };
type RequestError = { code: string; message: string };

const ERROR_KEYS: Record<string, MessageKey> = {
  cube_not_configured: "nodeData.error.notConfigured",
  cube_unreachable: "nodeData.error.unreachable",
  cube_unauthorized: "nodeData.error.unauthorized",
  cube_timeout: "nodeData.error.timeout",
  cube_query_failed: "nodeData.error.queryFailed",
  invalid_binding: "nodeData.error.invalidBinding",
  view_not_found: "nodeData.error.viewNotFound",
  node_not_found: "nodeData.error.nodeNotFound",
  network: "nodeData.error.network",
};

function asBinding(value: unknown): DataBinding | null {
  if (!value || typeof value !== "object") return null;
  const views = (value as { views?: unknown }).views;
  return Array.isArray(views) ? (value as DataBinding) : null;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch {
    throw { code: "network", message: "" } satisfies RequestError;
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = (payload as { detail?: unknown }).detail;
    if (detail && typeof detail === "object") {
      const { code = "network", message = "" } = detail as Partial<RequestError>;
      throw { code, message } satisfies RequestError;
    }
    throw { code: "network", message: typeof detail === "string" ? detail : "" } satisfies RequestError;
  }
  return payload as T;
}

function formatCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

/** Mount with a key derived from the node id and binding so a new selection starts fresh. */
export function NodeDataPanel({ nodeId, initialBinding }: { nodeId: string; initialBinding: unknown }) {
  const { t } = useI18n();
  const [binding, setBinding] = useState<DataBinding | null>(() => asBinding(initialBinding));
  const [activeView, setActiveView] = useState<string | null>(null);
  const [result, setResult] = useState<ViewResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<RequestError | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const errorText = (value: RequestError) => {
    const key = ERROR_KEYS[value.code];
    return key ? t(key, { message: value.message }) : value.message || value.code;
  };

  const openView = async (viewId: string) => {
    setActiveView(viewId);
    setResult(null);
    setError(null);
    setLoading(true);
    try {
      setResult(await requestJson<ViewResult>("/api/node-data/query", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ node_id: nodeId, view_id: viewId }),
      }));
    } catch (caught) {
      setError(caught as RequestError);
    } finally {
      setLoading(false);
    }
  };

  const saveBinding = async (next: unknown) => {
    setSaving(true);
    setError(null);
    try {
      const saved = await requestJson<{ binding: unknown }>("/api/node-data/binding", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ node_id: nodeId, binding: next }),
      });
      setBinding(asBinding(saved.binding));
      setDraft(null);
      setActiveView(null);
      setResult(null);
    } catch (caught) {
      setError(caught as RequestError);
    } finally {
      setSaving(false);
    }
  };

  const submitDraft = () => {
    if (draft === null) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(draft);
    } catch {
      setError({ code: "", message: t("nodeData.invalidJson") });
      return;
    }
    void saveBinding(parsed);
  };

  const startEditing = () => {
    setError(null);
    setDraft(JSON.stringify(binding ?? { views: [] }, null, 2));
  };

  const views = binding?.views ?? [];

  return (
    <details className="node-panel-collapse" open={views.length > 0}>
      <summary className="node-panel-summary">{t("nodeData.title")}</summary>
      <div className="node-panel-body" style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 8 }}>
        {views.length ? (
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {views.map((view) => (
              <button
                key={view.id}
                style={view.id === activeView ? activeChipStyle : chipStyle}
                onClick={() => void openView(view.id)}
                disabled={loading}
              >
                {view.label || view.id}
              </button>
            ))}
          </div>
        ) : (
          <div style={emptyTextStyle}>{t("nodeData.empty")}</div>
        )}

        {loading ? (
          <div style={{ ...emptyTextStyle, display: "flex", alignItems: "center", gap: 8 }}>
            <Loader2 size={13} className="animate-spin" />
            {t("nodeData.loading")}
          </div>
        ) : null}

        {error ? <div style={errorStyle}>{errorText(error)}</div> : null}

        {result ? (
          result.rows.length ? (
            <>
              <div style={emptyTextStyle}>
                {t("nodeData.rows", { count: result.row_count })} · {t("nodeData.limit", { limit: result.limit })}
              </div>
              <div style={tableWrapStyle}>
                <table style={tableStyle}>
                  <thead>
                    <tr>
                      {result.columns.map((column) => (
                        <th key={column.key} style={headCellStyle} title={column.key}>{column.title}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {result.rows.map((row, index) => (
                      <tr key={index}>
                        {result.columns.map((column) => (
                          <td key={column.key} style={cellStyle}>{formatCell(row[column.key])}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <div style={emptyTextStyle}>{t("nodeData.noRows")}</div>
          )
        ) : null}

        {draft !== null ? (
          <>
            <div style={emptyTextStyle}>{t("nodeData.help")}</div>
            <textarea
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              spellCheck={false}
              style={editorStyle}
            />
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button style={buttonStyle} onClick={submitDraft} disabled={saving}>
                {saving ? t("nodeData.saving") : t("nodeData.save")}
              </button>
              <button style={buttonStyle} onClick={() => setDraft(null)} disabled={saving}>
                {t("nodeData.cancel")}
              </button>
            </div>
          </>
        ) : (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button style={buttonStyle} onClick={startEditing}>{t("nodeData.edit")}</button>
            {binding ? (
              <button style={buttonStyle} onClick={() => void saveBinding(null)} disabled={saving}>
                {t("nodeData.remove")}
              </button>
            ) : null}
          </div>
        )}
      </div>
    </details>
  );
}

const emptyTextStyle: CSSProperties = {
  color: GRAPH_THEME.ui.text.muted,
  fontSize: 12,
  lineHeight: 1.5,
};

const errorStyle: CSSProperties = {
  ...emptyTextStyle,
  color: GRAPH_THEME.ui.control.dangerText,
  wordBreak: "break-word",
};

const chipStyle: CSSProperties = {
  background: "rgba(255, 255, 255, 0.04)",
  color: GRAPH_THEME.ui.text.body,
  padding: "5px 10px",
  borderRadius: 999,
  fontSize: 12,
  border: `1px solid ${GRAPH_THEME.ui.surface.panelBorder}`,
  cursor: "pointer",
};

const activeChipStyle: CSSProperties = {
  ...chipStyle,
  color: GRAPH_THEME.ui.text.strong,
  border: `1px solid ${GRAPH_THEME.ui.control.activeBorder}`,
  background: "rgba(98, 226, 205, 0.08)",
};

const buttonStyle: CSSProperties = {
  background: GRAPH_THEME.ui.control.defaultBg,
  border: `1px solid ${GRAPH_THEME.ui.control.defaultBorder}`,
  color: GRAPH_THEME.ui.control.defaultText,
  borderRadius: 12,
  padding: "7px 12px",
  fontSize: 12,
  fontWeight: 600,
  cursor: "pointer",
};

const tableWrapStyle: CSSProperties = {
  maxHeight: 320,
  overflow: "auto",
  border: `1px solid ${GRAPH_THEME.ui.surface.panelBorder}`,
  borderRadius: 10,
};

const tableStyle: CSSProperties = {
  width: "100%",
  borderCollapse: "collapse",
  fontSize: 12,
};

const headCellStyle: CSSProperties = {
  position: "sticky",
  top: 0,
  background: GRAPH_THEME.ui.control.inputBg,
  color: GRAPH_THEME.ui.text.muted,
  textAlign: "left",
  fontWeight: 700,
  padding: "7px 9px",
  whiteSpace: "nowrap",
  borderBottom: `1px solid ${GRAPH_THEME.ui.surface.panelBorder}`,
};

const cellStyle: CSSProperties = {
  color: GRAPH_THEME.ui.text.body,
  padding: "6px 9px",
  borderBottom: `1px solid ${GRAPH_THEME.ui.surface.divider}`,
  whiteSpace: "nowrap",
};

const editorStyle: CSSProperties = {
  width: "100%",
  minHeight: 200,
  background: GRAPH_THEME.ui.control.inputBg,
  border: `1px solid ${GRAPH_THEME.ui.control.inputBorder}`,
  color: GRAPH_THEME.ui.text.strong,
  borderRadius: 12,
  padding: "10px 12px",
  fontSize: 12,
  fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
  resize: "vertical",
};
