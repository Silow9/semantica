import { useEffect, useState, type CSSProperties, type FormEvent, type ReactElement } from "react";
import { AlertCircle, Cable, Database, GitBranch, Globe, Loader2, Mail, Plug, Rss, type LucideIcon } from "lucide-react";
import { useI18n } from "../../i18n";
import type { MessageKey } from "../../i18n/messages";

type SourceKind = "web" | "feed" | "api" | "sql" | "email" | "repo" | "mcp";

type SourceField = {
  name: string;
  label: MessageKey;
  type?: "text" | "password" | "number" | "textarea" | "select";
  placeholder?: string;
  options?: { value: string; label: MessageKey }[];
  initial?: string;
  portField?: string;
  portDefaults?: Record<string, string>;
};

type SourceForm = {
  label: MessageKey;
  icon: LucideIcon;
  fields: SourceField[];
};

type SourceKindStatus = { id: string; missing: string[] };

export type IngestedDocument = { id: string };

const sourceForms: Record<SourceKind, SourceForm> = {
  web: {
    label: "docs.source.web",
    icon: Globe,
    fields: [
      { name: "url", label: "docs.field.url", placeholder: "https://example.com" },
      {
        name: "mode",
        label: "docs.field.webMode",
        type: "select",
        initial: "url",
        options: [
          { value: "url", label: "docs.field.webModeUrl" },
          { value: "sitemap", label: "docs.field.webModeSitemap" },
          { value: "crawl", label: "docs.field.webModeCrawl" },
        ],
      },
      { name: "max_pages", label: "docs.field.maxPages", type: "number", initial: "10" },
    ],
  },
  feed: {
    label: "docs.source.feed",
    icon: Rss,
    fields: [{ name: "url", label: "docs.field.feedUrl", placeholder: "https://example.com/feed.xml" }],
  },
  api: {
    label: "docs.source.api",
    icon: Plug,
    fields: [
      { name: "url", label: "docs.field.url", placeholder: "https://api.example.com/items" },
      { name: "headers", label: "docs.field.headers", type: "textarea", placeholder: "{\"Authorization\": \"Bearer …\"}" },
    ],
  },
  sql: {
    label: "docs.source.sql",
    icon: Database,
    fields: [
      {
        name: "db_type",
        label: "docs.field.dbType",
        type: "select",
        initial: "postgresql",
        portField: "port",
        portDefaults: {
          postgresql: "5432",
          mysql: "3306",
          mariadb: "3306",
          mssql: "1433",
          oracle: "1521",
        },
        options: [
          { value: "postgresql", label: "docs.field.dbPostgresql" },
          { value: "mysql", label: "docs.field.dbMysql" },
          { value: "mariadb", label: "docs.field.dbMariadb" },
          { value: "mssql", label: "docs.field.dbMssql" },
          { value: "oracle", label: "docs.field.dbOracle" },
        ],
      },
      { name: "host", label: "docs.field.host", placeholder: "localhost" },
      { name: "port", label: "docs.field.port", type: "number", initial: "5432" },
      { name: "username", label: "docs.field.username" },
      { name: "password", label: "docs.field.password", type: "password" },
      { name: "database", label: "docs.field.database" },
      { name: "table", label: "docs.field.table" },
      { name: "query", label: "docs.field.query", type: "textarea", placeholder: "SELECT …" },
      { name: "limit", label: "docs.field.limit", type: "number", initial: "200" },
    ],
  },
  email: {
    label: "docs.source.email",
    icon: Mail,
    fields: [
      { name: "host", label: "docs.field.imapHost", placeholder: "imap.example.com" },
      { name: "username", label: "docs.field.username" },
      { name: "password", label: "docs.field.password", type: "password" },
      { name: "mailbox", label: "docs.field.mailbox", initial: "INBOX" },
      { name: "max_emails", label: "docs.field.maxEmails", type: "number", initial: "50" },
    ],
  },
  repo: {
    label: "docs.source.repo",
    icon: GitBranch,
    fields: [
      { name: "url", label: "docs.field.repoUrl", placeholder: "https://github.com/org/repo.git" },
      { name: "branch", label: "docs.field.branch" },
      { name: "extensions", label: "docs.field.extensions", placeholder: "py, md" },
    ],
  },
  mcp: {
    label: "docs.source.mcp",
    icon: Cable,
    fields: [
      { name: "url", label: "docs.field.mcpUrl", placeholder: "http://localhost:8000/mcp" },
      { name: "headers", label: "docs.field.headers", type: "textarea", placeholder: "{\"Authorization\": \"Bearer …\"}" },
    ],
  },
};

const sourceOrder = Object.keys(sourceForms) as SourceKind[];

const fieldStyle: CSSProperties = {
  width: "100%",
  padding: "6px 8px",
  borderRadius: 6,
  border: "1px solid var(--ws-border)",
  background: "rgba(0,0,0,0.18)",
  color: "var(--ws-text)",
  fontSize: 12,
};

const selectStyle: CSSProperties = {
  ...fieldStyle,
  background: "#141414",
  color: "#E8EAED",
  colorScheme: "dark",
};

const optionStyle: CSSProperties = {
  background: "#141414",
  color: "#E8EAED",
};

function initialValues(kind: SourceKind): Record<string, string> {
  return Object.fromEntries(sourceForms[kind].fields.map((field) => [field.name, field.initial ?? ""]));
}

async function readError(response: Response): Promise<string> {
  try {
    const body = await response.json() as { detail?: string };
    return body.detail || "Request failed";
  } catch {
    return "Request failed";
  }
}

export function SourceIngestPanel({
  libraryId,
  disabled,
  onIngested,
}: {
  libraryId: string | null;
  disabled: boolean;
  onIngested: (document: IngestedDocument) => Promise<void> | void;
}) {
  const { t } = useI18n();
  const [kind, setKind] = useState<SourceKind | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [missing, setMissing] = useState<Record<string, string[]>>({});
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void fetch("/api/documents/source-kinds")
      .then(async (response) => (response.ok ? response.json() as Promise<{ kinds: SourceKindStatus[] }> : { kinds: [] }))
      .then((body) => {
        if (active) setMissing(Object.fromEntries(body.kinds.map((entry) => [entry.id, entry.missing])));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  function choose(next: SourceKind) {
    setError(null);
    setKind((current) => (current === next ? null : next));
    setValues(initialValues(next));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!kind || !libraryId) return;
    setRunning(true);
    setError(null);
    try {
      const response = await fetch("/api/documents/ingest-source", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, library_id: libraryId, params: values }),
      });
      if (!response.ok) throw new Error(await readError(response));
      const body = await response.json() as { document: IngestedDocument };
      setValues(initialValues(kind));
      await onIngested(body.document);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Request failed");
    } finally {
      setRunning(false);
    }
  }

  const form = kind ? sourceForms[kind] : null;
  const missingDeps = kind ? missing[kind] ?? [] : [];

  return (
    <section style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div className="ws-label">{t("docs.sourcesTitle")}</div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {sourceOrder.map((id) => {
          const Icon = sourceForms[id].icon;
          const unavailable = (missing[id] ?? []).length > 0;
          return (
            <button
              key={id}
              type="button"
              className={`ws-btn ${kind === id ? "ws-btn--primary" : "ws-btn--ghost"}`}
              aria-pressed={kind === id}
              title={unavailable ? t("docs.sourceMissing", { packages: missing[id].join(" ") }) : undefined}
              disabled={disabled || running}
              onClick={() => choose(id)}
              style={{ padding: "6px 10px", opacity: unavailable ? 0.6 : 1 }}
            >
              <Icon size={13} />{t(sourceForms[id].label)}
            </button>
          );
        })}
      </div>
      {form ? (
        <form onSubmit={(event) => void submit(event)} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {form.fields.map((field) => {
            const id = `source-${kind}-${field.name}`;
            const common = {
              id,
              value: values[field.name] ?? "",
              placeholder: field.placeholder,
              disabled: running,
              style: fieldStyle,
            };
            const inputs: Record<NonNullable<SourceField["type"]>, () => ReactElement> = {
              text: () => <input {...common} onChange={(event) => setValues((current) => ({ ...current, [field.name]: event.target.value }))} />,
              password: () => <input {...common} type="password" autoComplete="off" onChange={(event) => setValues((current) => ({ ...current, [field.name]: event.target.value }))} />,
              number: () => <input {...common} type="number" min={1} onChange={(event) => setValues((current) => ({ ...current, [field.name]: event.target.value }))} />,
              textarea: () => <textarea {...common} rows={3} style={{ ...fieldStyle, resize: "vertical", fontFamily: "ui-monospace, Consolas, monospace" }} onChange={(event) => setValues((current) => ({ ...current, [field.name]: event.target.value }))} />,
              select: () => (
                <select
                  {...common}
                  style={selectStyle}
                  onChange={(event) => {
                    const next = event.target.value;
                    setValues((current) => {
                      const updated = { ...current, [field.name]: next };
                      if (field.portField && field.portDefaults) updated[field.portField] = field.portDefaults[next] ?? "";
                      return updated;
                    });
                  }}
                >
                  {field.options?.map((option) => <option key={option.value} value={option.value} style={optionStyle}>{t(option.label)}</option>)}
                </select>
              ),
            };
            return (
              <div key={field.name}>
                <label className="ws-label" htmlFor={id}>{t(field.label)}</label>
                {inputs[field.type ?? "text"]()}
              </div>
            );
          })}
          {missingDeps.length > 0 ? (
            <div className="ws-body" style={{ fontSize: 11, color: "var(--ws-amber, #e0b050)" }}>
              {t("docs.sourceMissing", { packages: missingDeps.join(" ") })}
            </div>
          ) : null}
          <button type="submit" className="ws-btn ws-btn--primary" disabled={running || !libraryId} style={{ justifyContent: "center" }}>
            {running ? <><Loader2 size={14} className="ws-spin" />{t("docs.sourceRunning")}</> : t("docs.sourceRun")}
          </button>
        </form>
      ) : null}
      {error ? (
        <div style={{ display: "flex", gap: 8, color: "var(--ws-red)", fontSize: 12 }}>
          <AlertCircle size={14} />
          <span>{error}</span>
        </div>
      ) : null}
    </section>
  );
}
