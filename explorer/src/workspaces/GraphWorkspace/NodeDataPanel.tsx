import { useEffect, useState, type CSSProperties, type Dispatch, type ReactElement, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import { Loader2, X } from "lucide-react";
import { useI18n } from "../../i18n";
import type { MessageKey } from "../../i18n/messages";
import { GRAPH_THEME } from "./graphTheme";

export const DATA_BINDING_PROPERTY = "data_binding";

type DataView = { id: string; label: string; query?: Record<string, unknown> | string; table?: string };
type SqlConnection = { db_type: string; host: string; port: string; username: string; password: string; database: string };
type SqlDraft = { connection: SqlConnection; table: string; query: string };
type DataBinding = { source?: string; connection?: Partial<SqlConnection>; views: DataView[] };
type Column = { key: string; title: string; type: string };
type ViewResult = { columns: Column[]; rows: Record<string, unknown>[]; row_count: number; limit: number };
type RequestError = { code: string; message: string };

const ERROR_KEYS: Record<string, MessageKey> = {
  cube_not_configured: "nodeData.error.notConfigured",
  cube_unreachable: "nodeData.error.unreachable",
  cube_unauthorized: "nodeData.error.unauthorized",
  cube_timeout: "nodeData.error.timeout",
  cube_query_failed: "nodeData.error.queryFailed",
  sql_query_failed: "nodeData.error.sqlFailed",
  sql_not_configured: "nodeData.error.sqlNotConfigured",
  invalid_binding: "nodeData.error.invalidBinding",
  view_not_found: "nodeData.error.viewNotFound",
  node_not_found: "nodeData.error.nodeNotFound",
  network: "nodeData.error.network",
};

const SQL_PORTS: Record<string, string> = {
  postgresql: "5432",
  mysql: "3306",
  mariadb: "3306",
  mssql: "1433",
  oracle: "1521",
};

const SQL_TYPES: { value: string; label: MessageKey }[] = [
  { value: "postgresql", label: "docs.field.dbPostgresql" },
  { value: "mysql", label: "docs.field.dbMysql" },
  { value: "mariadb", label: "docs.field.dbMariadb" },
  { value: "mssql", label: "docs.field.dbMssql" },
  { value: "oracle", label: "docs.field.dbOracle" },
];

function emptySql(): SqlDraft {
  return {
    connection: { db_type: "postgresql", host: "", port: SQL_PORTS.postgresql, username: "", password: "", database: "" },
    table: "",
    query: "",
  };
}

function sqlFromBinding(binding: DataBinding | null): SqlDraft {
  const blank = emptySql();
  const view = binding?.views?.[0];
  return {
    connection: { ...blank.connection, ...binding?.connection, port: String(binding?.connection?.port ?? blank.connection.port) },
    table: view?.table || "",
    query: typeof view?.query === "string" ? view.query : "",
  };
}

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

const SOURCE_LABELS = {
  cube: "nodeData.source.cube",
  sql: "nodeData.source.sql",
} as const satisfies Record<"cube" | "sql", MessageKey>;

type EditorFields = {
  draft: string;
  setDraft: (value: string) => void;
  connection: SqlConnection;
  table: string;
  query: string;
  disabled: boolean;
  onConnection: Dispatch<SetStateAction<SqlConnection>>;
  onTable: (value: string) => void;
  onQuery: (value: string) => void;
  help: string;
};

const EDITORS: Record<"cube" | "sql", (fields: EditorFields) => ReactElement> = {
  cube: ({ draft, setDraft, help }) => (
    <>
      <div style={emptyTextStyle}>{help}</div>
      <textarea value={draft} onChange={(event) => setDraft(event.target.value)} spellCheck={false} style={editorStyle} />
    </>
  ),
  sql: ({ connection, table, query, disabled, onConnection, onTable, onQuery }) => (
    <SqlBindingForm connection={connection} table={table} query={query} disabled={disabled} onConnection={onConnection} onTable={onTable} onQuery={onQuery} />
  ),
};

function SqlBindingForm({
  connection,
  table,
  query,
  disabled,
  onConnection,
  onTable,
  onQuery,
}: {
  connection: SqlConnection;
  table: string;
  query: string;
  disabled: boolean;
  onConnection: Dispatch<SetStateAction<SqlConnection>>;
  onTable: (value: string) => void;
  onQuery: (value: string) => void;
}) {
  const { t } = useI18n();
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={emptyTextStyle}>{t("nodeData.helpSql")}</div>
      <label style={fieldStyle}>
        <span style={emptyTextStyle}>{t("docs.field.dbType")}</span>
        <select
          value={connection.db_type}
          disabled={disabled}
          style={selectStyle}
          onChange={(event) => {
            const dbType = event.target.value;
            onConnection((current) => ({ ...current, db_type: dbType, port: SQL_PORTS[dbType] ?? current.port }));
          }}
        >
          {SQL_TYPES.map((item) => <option key={item.value} value={item.value} style={optionStyle}>{t(item.label)}</option>)}
        </select>
      </label>
      {([
        ["host", "docs.field.host", "text"],
        ["port", "docs.field.port", "text"],
        ["username", "docs.field.username", "text"],
        ["password", "docs.field.password", "password"],
        ["database", "docs.field.database", "text"],
      ] as const).map(([name, label, type]) => (
        <label key={name} style={fieldStyle}>
          <span style={emptyTextStyle}>{t(label)}</span>
          <input
            type={type}
            value={connection[name]}
            disabled={disabled}
            autoComplete="off"
            style={inputStyle}
            onChange={(event) => onConnection((current) => ({ ...current, [name]: event.target.value }))}
          />
        </label>
      ))}
      <label style={fieldStyle}>
        <span style={emptyTextStyle}>{t("docs.field.table")}</span>
        <input value={table} disabled={disabled} style={inputStyle} onChange={(event) => onTable(event.target.value)} />
      </label>
      <label style={fieldStyle}>
        <span style={emptyTextStyle}>{t("docs.field.query")}</span>
        <textarea value={query} disabled={disabled} spellCheck={false} rows={4} placeholder={t("nodeData.sqlPlaceholder")} style={{ ...inputStyle, resize: "vertical" }} onChange={(event) => onQuery(event.target.value)} />
      </label>
    </div>
  );
}

/** Mount with a key derived from the node id and binding so a new selection starts fresh. */
export function NodeDataPanel({ nodeId, initialBinding }: { nodeId: string; initialBinding: unknown }) {
  const { t } = useI18n();
  const [binding, setBinding] = useState<DataBinding | null>(() => asBinding(initialBinding));
  const [activeView, setActiveView] = useState<string | null>(null);
  const [result, setResult] = useState<ViewResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<RequestError | null>(null);
  const [editor, setEditor] = useState<"cube" | "sql" | null>(null);
  const [draft, setDraft] = useState("");
  const [sqlConnection, setSqlConnection] = useState<SqlConnection>(emptySql().connection);
  const [sqlTable, setSqlTable] = useState("");
  const [sqlQuery, setSqlQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [viewerOpen, setViewerOpen] = useState(false);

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
      setEditor(null);
      setActiveView(null);
      setResult(null);
    } catch (caught) {
      setError(caught as RequestError);
    } finally {
      setSaving(false);
    }
  };

  const submitDraft = () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(draft);
    } catch {
      setError({ code: "", message: t("nodeData.invalidJson") });
      return;
    }
    void saveBinding(parsed);
  };

  const submitSql = () => {
    const table = sqlTable.trim();
    const query = sqlQuery.trim();
    void saveBinding({
      source: "sql",
      connection: sqlConnection,
      views: [{ id: "table", label: table || "SQL", table, query }],
    });
  };

  const openEditor = (source: "cube" | "sql") => {
    setError(null);
    setEditor(source);
    const openers = {
      cube: () => setDraft(JSON.stringify(binding?.source === "sql" ? { views: [] } : binding ?? { views: [] }, null, 2)),
      sql: () => {
        const next = sqlFromBinding(binding?.source === "sql" ? binding : null);
        setSqlConnection(next.connection);
        setSqlTable(next.table);
        setSqlQuery(next.query);
        void requestJson<{ binding: unknown }>(`/api/node-data/binding?node_id=${encodeURIComponent(nodeId)}`)
          .then((saved) => {
            const loaded = sqlFromBinding(asBinding(saved.binding));
            setSqlConnection(loaded.connection);
            setSqlTable(loaded.table);
            setSqlQuery(loaded.query);
          })
          .catch((caught) => setError(caught as RequestError));
      },
    };
    openers[source]();
  };

  const startEditing = () => openEditor(binding?.source === "sql" ? "sql" : "cube");

  const views = binding?.views ?? [];

  const openViewer = () => {
    const first = views[0];
    if (!first) return;
    setViewerOpen(true);
    void openView(first.id);
  };

  useEffect(() => {
    if (!viewerOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setViewerOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [viewerOpen]);

  return (
    <details className="node-panel-collapse" open={views.length > 0}>
      <summary className="node-panel-summary">{t("nodeData.title")}</summary>
      <div className="node-panel-body" style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 8 }}>
        {views.length ? null : <div style={emptyTextStyle}>{t("nodeData.empty")}</div>}

        {error && !viewerOpen ? <div style={errorStyle}>{errorText(error)}</div> : null}

        {editor ? (
          <>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {(["cube", "sql"] as const).map((source) => (
                <button
                  key={source}
                  type="button"
                  style={editor === source ? activeChipStyle : chipStyle}
                  onClick={() => openEditor(source)}
                  disabled={saving}
                >
                  {t(SOURCE_LABELS[source])}
                </button>
              ))}
            </div>
            {EDITORS[editor]({
              draft,
              setDraft,
              connection: sqlConnection,
              table: sqlTable,
              query: sqlQuery,
              disabled: saving,
              onConnection: setSqlConnection,
              onTable: setSqlTable,
              onQuery: setSqlQuery,
              help: t("nodeData.help"),
            })}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button style={buttonStyle} onClick={{ cube: submitDraft, sql: submitSql }[editor]} disabled={saving}>
                {saving ? t("nodeData.saving") : t("nodeData.save")}
              </button>
              <button style={buttonStyle} onClick={() => setEditor(null)} disabled={saving}>
                {t("nodeData.cancel")}
              </button>
            </div>
          </>
        ) : (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {views.length ? (
              <button style={buttonStyle} onClick={openViewer}>{t("nodeData.view")}</button>
            ) : null}
            <button style={buttonStyle} onClick={startEditing}>{t("nodeData.edit")}</button>
            {binding ? (
              <button style={buttonStyle} onClick={() => void saveBinding(null)} disabled={saving}>
                {t("nodeData.remove")}
              </button>
            ) : null}
          </div>
        )}
      </div>
      {viewerOpen ? (
        <DataViewDialog
          title={t("nodeData.title")}
          closeLabel={t("nodeData.close")}
          views={views}
          source={binding?.source}
          activeView={activeView}
          loading={loading}
          error={error ? errorText(error) : null}
          result={result}
          onSelect={(viewId) => void openView(viewId)}
          onClose={() => setViewerOpen(false)}
        />
      ) : null}
    </details>
  );
}

function viewCaption(source: string | undefined, view: DataView): string {
  return source === "sql" ? (view.table || view.label || view.id) : (view.label || view.id);
}

function DataViewDialog({
  title,
  closeLabel,
  views,
  source,
  activeView,
  loading,
  error,
  result,
  onSelect,
  onClose,
}: {
  title: string;
  closeLabel: string;
  views: DataView[];
  source?: string;
  activeView: string | null;
  loading: boolean;
  error: string | null;
  result: ViewResult | null;
  onSelect: (viewId: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  return createPortal(
    <div role="presentation" onClick={onClose} style={overlayStyle}>
      <div role="dialog" aria-modal="true" aria-label={title} onClick={(event) => event.stopPropagation()} style={dialogStyle}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <h3 style={dialogTitleStyle}>{title}</h3>
          <button type="button" aria-label={closeLabel} title={closeLabel} onClick={onClose} style={closeButtonStyle}>
            <X size={14} />
          </button>
        </div>
        {views.length > 1 ? (
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {views.map((view) => (
              <button
                key={view.id}
                type="button"
                style={view.id === activeView ? activeChipStyle : chipStyle}
                onClick={() => onSelect(view.id)}
                disabled={loading}
              >
                {viewCaption(source, view)}
              </button>
            ))}
          </div>
        ) : null}
        {loading ? (
          <div style={{ ...emptyTextStyle, display: "flex", alignItems: "center", gap: 8 }}>
            <Loader2 size={13} className="animate-spin" />
            {t("nodeData.loading")}
          </div>
        ) : null}
        {error ? <div style={errorStyle}>{error}</div> : null}
        {result ? (
          result.rows.length ? (
            <>
              <div style={emptyTextStyle}>
                {t("nodeData.rows", { count: result.row_count })} · {t("nodeData.limit", { limit: result.limit })}
              </div>
              <div style={{ ...tableWrapStyle, maxHeight: "none", flex: 1 }}>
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
      </div>
    </div>,
    document.body,
  );
}

const overlayStyle: CSSProperties = {
  position: "fixed",
  inset: 0,
  zIndex: 80,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: 24,
  background: "rgba(0, 0, 0, 0.62)",
};

const dialogStyle: CSSProperties = {
  width: "min(920px, 100%)",
  maxHeight: "min(80vh, 720px)",
  display: "flex",
  flexDirection: "column",
  gap: 12,
  padding: 16,
  overflow: "auto",
  background: "#141414",
  color: GRAPH_THEME.ui.text.body,
  border: `1px solid ${GRAPH_THEME.ui.surface.panelBorder}`,
  borderRadius: 12,
  boxShadow: GRAPH_THEME.ui.surface.shadow,
};

const dialogTitleStyle: CSSProperties = {
  margin: 0,
  flex: 1,
  fontSize: 16,
  color: GRAPH_THEME.ui.text.strong,
};

const closeButtonStyle: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  background: "transparent",
  border: `1px solid ${GRAPH_THEME.ui.control.defaultBorder}`,
  color: GRAPH_THEME.ui.text.body,
  borderRadius: 8,
  padding: "4px 8px",
  cursor: "pointer",
};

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

const fieldStyle: CSSProperties = { display: "flex", flexDirection: "column", gap: 4 };

const inputStyle: CSSProperties = {
  width: "100%",
  background: GRAPH_THEME.ui.control.inputBg,
  border: `1px solid ${GRAPH_THEME.ui.control.inputBorder}`,
  color: GRAPH_THEME.ui.text.strong,
  borderRadius: 8,
  padding: "6px 8px",
  fontSize: 12,
};

const selectStyle: CSSProperties = {
  ...inputStyle,
  background: "#141414",
  color: "#E8EAED",
  colorScheme: "dark",
};

const optionStyle: CSSProperties = { background: "#141414", color: "#E8EAED" };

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
