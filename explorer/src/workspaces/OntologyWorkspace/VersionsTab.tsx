import { useCallback, useEffect, useState } from "react";
import { t, useI18n } from "../../i18n";
import type { MessageKey } from "../../i18n/messages";
import type { OntologyEntry } from "./types";

const STATE_KEYS: Record<string, MessageKey> = {
  draft: "versions.state.draft",
  proposed: "versions.state.proposed",
  approved: "versions.state.approved",
  published: "versions.state.published",
  rejected: "versions.state.rejected",
};

function stateLabel(state: string) {
  const key = STATE_KEYS[state];
  return key ? t(key) : state;
}

function formatWhen(date: string) {
  const parsed = date ? new Date(date) : null;
  if (!parsed || Number.isNaN(parsed.getTime())) return "";
  return parsed.toLocaleString();
}

function formatStamp(author: string, date: string) {
  const when = formatWhen(date);
  return [author, when ? t("versions.modified", { date: when }) : ""].filter(Boolean).join(" • ");
}

function asList<T>(data: unknown): T[] {
  return Array.isArray(data) ? data : [];
}

function versionQuery(ontologyUri: string, graphId: string) {
  const params = new URLSearchParams();
  if (ontologyUri) params.set("uri", ontologyUri);
  if (graphId) params.set("graph_id", graphId);
  return params.toString();
}
import {
  Layers,
  GitMerge,
  Clock,
  FileText,
  CheckCircle,
  XCircle,
  AlertCircle,
  Send,
  X,
  ArrowRight,
  Scale,
} from "lucide-react";

interface GraphOption {
  id: string;
  name: string;
}

interface VersionEntry {
  version_id: string;
  ontology_uri: string;
  state: "draft" | "published";
  author: string;
  date: string;
  diff_summary: Record<string, any>;
}

interface Proposal {
  proposal_id: string;
  draft_id: string;
  ontology_uri: string;
  summary: string;
  author: string;
  reviewer: string | null;
  state: "draft" | "proposed" | "approved" | "published" | "rejected";
  impact_analysis: Record<string, any>;
  shacl_validation: Record<string, any>;
  created_at: string;
  updated_at: string;
  comments: Record<string, any>[];
}

export function VersionsTab() {
  const { t } = useI18n();
  const [graphs, setGraphs] = useState<GraphOption[]>([]);
  const [graphId, setGraphId] = useState("");
  const [registry, setRegistry] = useState<OntologyEntry[]>([]);
  const [ontologyUri, setOntologyUri] = useState<string>("");
  const [versions, setVersions] = useState<VersionEntry[]>([]);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [selectedProposal, setSelectedProposal] = useState<Proposal | null>(null);
  const [showProposalModal, setShowProposalModal] = useState(false);
  const [showCompareModal, setShowCompareModal] = useState(false);
  const [comparePair, setComparePair] = useState<{ v1: string; v2: string } | null>(null);
  const [compareResult, setCompareResult] = useState<Record<string, any> | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");

  const loadVersions = useCallback(async () => {
    if (!ontologyUri) return;
    setError("");
    try {
      const response = await fetch(`/api/ontology/versions?${versionQuery(ontologyUri, graphId)}`);
      if (response.ok) {
        const data = await response.json();
        setVersions(asList<VersionEntry>(data));
        if (response.status === 207) setError(data.message || t("versions.partialVersions"));
      } else {
        setError(t("versions.loadFailedStatus", { status: response.status }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("versions.loadFailed"));
    }
  }, [ontologyUri, graphId]);

  const loadProposals = useCallback(async () => {
    if (!ontologyUri) return;
    setError("");
    try {
      const response = await fetch(`/api/ontology/proposals?ontology_uri=${encodeURIComponent(ontologyUri)}`);
      if (response.ok) {
        const data = await response.json();
        setProposals(asList<Proposal>(data));
        if (response.status === 207) setError(data.message || t("versions.partialProposals"));
      } else {
        setError(t("versions.proposalsFailedStatus", { status: response.status }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("versions.proposalsFailed"));
    }
  }, [ontologyUri]);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/graphs")
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error(t("graphs.failed")))))
      .then((data: { active_id?: string | null; graphs?: GraphOption[] }) => {
        if (cancelled) return;
        const options = Array.isArray(data.graphs) ? data.graphs : [];
        setGraphs(options);
        setGraphId((current) => current || data.active_id || options[0]?.id || "");
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : t("graphs.failed"));
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!graphId) return;
    let cancelled = false;
    const query = new URLSearchParams({ graph_id: graphId });
    fetch(`/api/ontology/registry?${query}`)
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error(t("versions.loadFailed")))))
      .then((entries: unknown) => {
        if (cancelled) return;
        const list = asList<OntologyEntry>(entries);
        setRegistry(list);
        setOntologyUri((current) => (list.some((entry) => entry.uri === current) ? current : list[0]?.uri || ""));
      })
      .catch((err) => {
        if (cancelled) return;
        setRegistry([]);
        setOntologyUri("");
        setError(err instanceof Error ? err.message : t("versions.loadFailed"));
      });
    return () => { cancelled = true; };
  }, [graphId]);

  useEffect(() => {
    let ignore = false;
    async function fetchInitial() {
      if (!ontologyUri) {
        if (!ignore) {
          setVersions([]);
          setProposals([]);
        }
        return;
      }
      if (!ignore) setError("");
      try {
        const propRes = await fetch(`/api/ontology/proposals?ontology_uri=${encodeURIComponent(ontologyUri)}`);
        if (propRes.ok) {
          const propData = await propRes.json();
          if (!ignore) {
            setProposals(asList<Proposal>(propData));
            if (propRes.status === 207) setError(propData.message || t("versions.partialProposals"));
          }
        } else if (!ignore) {
          setError(t("versions.proposalsFailedStatus", { status: propRes.status }));
        }
      } catch (err) {
        if (!ignore) setError(err instanceof Error ? err.message : t("versions.proposalsFailed"));
      }

      try {
        const verRes = await fetch(`/api/ontology/versions?${versionQuery(ontologyUri, graphId)}`);
        if (verRes.ok) {
          const verData = await verRes.json();
          if (!ignore) {
            setVersions(asList<VersionEntry>(verData));
            if (verRes.status === 207) setError(verData.message || t("versions.partialVersions"));
          }
        } else if (!ignore) {
          setError((prev) => prev || t("versions.loadFailedStatus", { status: verRes.status }));
        }
      } catch (err) {
        if (!ignore) setError((prev) => prev || (err instanceof Error ? err.message : t("versions.loadFailed")));
      }
    }
    void fetchInitial();
    return () => { ignore = true; };
  }, [ontologyUri, graphId]);

  const approveProposal = useCallback(async (proposalId: string) => {
    setError("");
    try {
      const response = await fetch(`/api/ontology/proposals/${proposalId}/approve`, {
        method: "POST",
      });
      if (response.ok) {
        if (response.status === 207) {
          const data = await response.json().catch(() => ({}));
          setError(data.message || t("versions.partialApprove"));
        } else {
          alert(t("versions.approvedAlert"));
        }
        loadProposals();
      } else {
        setError(t("versions.approveFailedStatus", { status: response.status }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("versions.approveFailed"));
    }
  }, [loadProposals]);

  const rejectProposal = useCallback(async (proposalId: string) => {
    setError("");
    try {
      const response = await fetch(`/api/ontology/proposals/${proposalId}/reject`, {
        method: "POST",
      });
      if (response.ok) {
        if (response.status === 207) {
          const data = await response.json().catch(() => ({}));
          setError(data.message || t("versions.partialReject"));
        } else {
          alert(t("versions.rejectedAlert"));
        }
        loadProposals();
      } else {
        setError(t("versions.rejectFailedStatus", { status: response.status }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("versions.rejectFailed"));
    }
  }, [loadProposals]);

  const publishProposal = useCallback(async (proposalId: string) => {
    setError("");
    try {
      const response = await fetch(`/api/ontology/proposals/${proposalId}/publish`, {
        method: "POST",
      });
      if (response.ok) {
        if (response.status === 207) {
          const data = await response.json().catch(() => ({}));
          setError(data.message || t("versions.partialPublish"));
        } else {
          alert(t("versions.publishedAlert"));
        }
        loadProposals();
        loadVersions();
      } else {
        setError(t("versions.publishFailedStatus", { status: response.status }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("versions.publishFailed"));
    }
  }, [loadProposals, loadVersions]);

  const runVersionComparison = useCallback(async () => {
    if (!comparePair || !ontologyUri) return;
    setIsLoading(true);
    setError("");
    try {
      const response = await fetch(`/api/ontology/versions/${encodeURIComponent(ontologyUri)}/compare?${versionQuery("", graphId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          version1: comparePair.v1,
          version2: comparePair.v2,
        }),
      });
      if (response.ok) {
        const data = await response.json();
        if (response.status === 207) setError(data.message || t("versions.partialCompare"));
        setCompareResult(data);
      } else {
        setError(t("versions.compareFailedStatus", { status: response.status }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("versions.compareFailed"));
    } finally {
      setIsLoading(false);
    }
  }, [comparePair, ontologyUri, graphId]);

  const getStateIcon = (state: string) => {
    switch (state) {
      case "published":
        return <CheckCircle size={16} color="#4cc38a" />;
      case "approved":
        return <CheckCircle size={16} color="#4aa3ff" />;
      case "rejected":
        return <XCircle size={16} color="#ff6b6b" />;
      case "proposed":
        return <AlertCircle size={16} color="#f2b66d" />;
      default:
        return <Clock size={16} color="#8fa8c6" />;
    }
  };

  const containerStyle: React.CSSProperties = {
    display: "flex",
    flexDirection: "column",
    height: "100%",
    background: "var(--ws-nested-bg)",
    padding: "20px",
    overflow: "auto",
  };

  const headerStyle: React.CSSProperties = {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: "20px",
  };

  const titleStyle: React.CSSProperties = {
    margin: 0,
    color: "#ebf3ff",
    fontSize: "20px",
    fontWeight: "700",
  };

  const sectionStyle: React.CSSProperties = {
    marginBottom: "24px",
  };

  const sectionTitleStyle: React.CSSProperties = {
    margin: "0 0 12px",
    color: "#ebf3ff",
    fontSize: "14px",
    fontWeight: "600",
    display: "flex",
    alignItems: "center",
    gap: "8px",
  };

  const listStyle: React.CSSProperties = {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
  };

  const itemStyle: React.CSSProperties = {
    display: "flex",
    alignItems: "center",
    gap: "12px",
    padding: "12px 16px",
    borderRadius: "8px",
    background: "rgba(28, 28, 28, 0.8)",
    border: "1px solid rgba(127, 208, 255, 0.12)",
    transition: "160ms ease",
  };

  const modalOverlayStyle: React.CSSProperties = {
    position: "fixed",
    inset: 0,
    background: "rgba(0, 0, 0, 0.7)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    zIndex: 1000,
  };

  const modalStyle: React.CSSProperties = {
    background: "rgba(28, 28, 28, 0.95)",
    border: "1px solid rgba(127, 208, 255, 0.2)",
    borderRadius: "12px",
    padding: "24px",
    minWidth: "480px",
    maxWidth: "640px",
    maxHeight: "80vh",
    overflow: "auto",
    backdropFilter: "blur(18px)",
  };

  const buttonStyle: React.CSSProperties = {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    padding: "8px 14px",
    borderRadius: "6px",
    border: "1px solid rgba(127, 208, 255, 0.2)",
    background: "rgba(74, 163, 255, 0.1)",
    color: "#ebf3ff",
    fontSize: "12px",
    fontWeight: "600",
    cursor: "pointer",
    transition: "160ms ease",
  };

  const inputStyle: React.CSSProperties = {
    width: "100%",
    padding: "10px 12px",
    borderRadius: "6px",
    border: "1px solid rgba(127, 208, 255, 0.2)",
    background: "rgba(12, 12, 12, 0.8)",
    color: "#ebf3ff",
    fontSize: "13px",
    marginBottom: "12px",
  };

  const errorStyle: React.CSSProperties = { padding: "12px", borderRadius: "14px", color: "#ffb4c2", background: "rgba(255,157,175,0.1)", border: "1px solid rgba(255,157,175,0.18)", marginBottom: "16px" };

  return (
    <div style={containerStyle}>
      <div style={headerStyle}>
        <h1 style={titleStyle}>{t("versions.title")}</h1>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
          <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <span style={{ color: "#8fa8c6", fontSize: 11, fontWeight: 600 }}>{t("versions.graph")}</span>
            <select
              aria-label={t("versions.graph")}
              value={graphId}
              onChange={(event) => {
                setGraphId(event.target.value);
                setRegistry([]);
                setOntologyUri("");
              }}
              style={{ ...inputStyle, width: 220, marginBottom: 0 }}
            >
              {graphs.map((graph) => (
                <option key={graph.id} value={graph.id}>{graph.name}</option>
              ))}
            </select>
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <span style={{ color: "#8fa8c6", fontSize: 11, fontWeight: 600 }}>{t("versions.ontology")}</span>
            <select
              aria-label={t("versions.ontology")}
              value={ontologyUri}
              onChange={(event) => setOntologyUri(event.target.value)}
              style={{ ...inputStyle, width: 280, marginBottom: 0 }}
            >
              {registry.map((entry) => (
                <option key={entry.uri} value={entry.uri}>{entry.name}</option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {error ? <div style={errorStyle}>{error}</div> : null}

      <div style={sectionStyle}>
        <h2 style={sectionTitleStyle}>
          <Layers size={16} />
          {t("versions.history")}
        </h2>
        <div style={listStyle}>
          {versions.length === 0 ? (
            <div style={{ color: "#8fa8c6", fontSize: "13px" }}>{t("versions.none")}</div>
          ) : (
            versions.map((version) => (
              <div key={version.version_id} style={itemStyle}>
                {getStateIcon(version.state)}
                <div style={{ flex: 1 }}>
                  <div style={{ color: "#ebf3ff", fontSize: "13px", fontWeight: "600" }}>
                    {version.version_id}
                  </div>
                  <div style={{ color: "#8fa8c6", fontSize: "11px" }}>
                    {formatStamp(version.author, version.date)}
                  </div>
                </div>
                <button
                  style={buttonStyle}
                  onClick={() => {
                    setComparePair({ v1: version.version_id, v2: versions[0]?.version_id || "" });
                    setShowCompareModal(true);
                  }}
                >
                  <ArrowRight size={12} />
                  {t("versions.compareBtn")}
                </button>
              </div>
            ))
          )}
        </div>
      </div>

      <div style={sectionStyle}>
        <h2 style={sectionTitleStyle}>
          <GitMerge size={16} />
          {t("versions.proposals")}
        </h2>
        <div style={listStyle}>
          {proposals.length === 0 ? (
            <div style={{ color: "#8fa8c6", fontSize: "13px" }}>{t("versions.noProposals")}</div>
          ) : (
            proposals.map((proposal) => (
              <div key={proposal.proposal_id} style={itemStyle}>
                {getStateIcon(proposal.state)}
                <div style={{ flex: 1 }}>
                  <div style={{ color: "#ebf3ff", fontSize: "13px", fontWeight: "600" }}>
                    {proposal.summary}
                  </div>
                  <div style={{ color: "#8fa8c6", fontSize: "11px" }}>
                    {formatStamp(proposal.author, proposal.created_at)}
                  </div>
                </div>
                {proposal.state === "proposed" && (
                  <div style={{ display: "flex", gap: "6px" }}>
                    <button style={buttonStyle} onClick={() => approveProposal(proposal.proposal_id)}>
                      <CheckCircle size={12} />
                      {t("versions.approve")}
                    </button>
                    <button style={buttonStyle} onClick={() => rejectProposal(proposal.proposal_id)}>
                      <XCircle size={12} />
                      {t("versions.reject")}
                    </button>
                  </div>
                )}
                {proposal.state === "approved" && (
                  <button style={buttonStyle} onClick={() => publishProposal(proposal.proposal_id)}>
                    <Send size={12} />
                    {t("versions.publish")}
                  </button>
                )}
                <button
                  style={buttonStyle}
                  onClick={() => {
                    setSelectedProposal(proposal);
                    setShowProposalModal(true);
                  }}
                >
                  <FileText size={12} />
                  {t("versions.detailsBtn")}
                </button>
              </div>
            ))
          )}
        </div>
      </div>

      {showProposalModal && selectedProposal && (
        <div style={modalOverlayStyle} onClick={() => setShowProposalModal(false)}>
          <div style={modalStyle} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "16px" }}>
              <h3 style={{ margin: 0, color: "#ebf3ff", fontSize: "16px" }}>{t("versions.details")}</h3>
              <button onClick={() => setShowProposalModal(false)} style={{ background: "none", border: "none", color: "#8fa8c6", cursor: "pointer" }}>
                <X size={18} />
              </button>
            </div>
            <div style={{ marginBottom: "12px" }}>
              <label style={{ display: "block", color: "#8fa8c6", fontSize: "12px", marginBottom: "4px" }}>
                {t("versions.summary")}
              </label>
              <div style={{ color: "#ebf3ff", fontSize: "13px" }}>{selectedProposal.summary}</div>
            </div>
            <div style={{ marginBottom: "12px" }}>
              <label style={{ display: "block", color: "#8fa8c6", fontSize: "12px", marginBottom: "4px" }}>
                {t("versions.state")}
              </label>
              <div style={{ display: "flex", alignItems: "center", gap: "6px", color: "#ebf3ff", fontSize: "13px" }}>
                {getStateIcon(selectedProposal.state)}
                {stateLabel(selectedProposal.state)}
              </div>
            </div>
            <div style={{ marginBottom: "12px" }}>
              <label style={{ display: "block", color: "#8fa8c6", fontSize: "12px", marginBottom: "4px" }}>
                {t("versions.impact")}
              </label>
              <pre style={{ background: "rgba(12, 12, 12, 0.8)", padding: "12px", borderRadius: "6px", color: "#ebf3ff", fontSize: "12px", overflow: "auto" }}>
                {JSON.stringify(selectedProposal.impact_analysis, null, 2)}
              </pre>
            </div>
            <div style={{ marginBottom: "12px" }}>
              <label style={{ display: "block", color: "#8fa8c6", fontSize: "12px", marginBottom: "4px" }}>
                {t("versions.shacl")}
              </label>
              <pre style={{ background: "rgba(12, 12, 12, 0.8)", padding: "12px", borderRadius: "6px", color: "#ebf3ff", fontSize: "12px", overflow: "auto" }}>
                {JSON.stringify(selectedProposal.shacl_validation, null, 2)}
              </pre>
            </div>
            <div>
              <label style={{ display: "block", color: "#8fa8c6", fontSize: "12px", marginBottom: "4px" }}>
                {t("versions.comments", { count: selectedProposal.comments.length })}
              </label>
              <div style={{ maxHeight: "120px", overflow: "auto" }}>
                {selectedProposal.comments.map((comment) => (
                  <div key={comment.id} style={{ padding: "8px", background: "rgba(12, 12, 12, 0.6)", borderRadius: "4px", marginBottom: "6px" }}>
                    <div style={{ color: "#ebf3ff", fontSize: "12px", fontWeight: "600" }}>{comment.author}</div>
                    <div style={{ color: "#8fa8c6", fontSize: "11px" }}>{comment.text}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {showCompareModal && comparePair && (
        <div style={modalOverlayStyle} onClick={() => setShowCompareModal(false)}>
          <div style={modalStyle} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "16px" }}>
              <h3 style={{ margin: 0, color: "#ebf3ff", fontSize: "16px" }}>{t("versions.compare")}</h3>
              <button onClick={() => setShowCompareModal(false)} style={{ background: "none", border: "none", color: "#8fa8c6", cursor: "pointer" }}>
                <X size={18} />
              </button>
            </div>
            <div style={{ display: "flex", gap: "12px", marginBottom: "16px" }}>
              <div style={{ flex: 1 }}>
                <label style={{ display: "block", color: "#8fa8c6", fontSize: "12px", marginBottom: "4px" }}>
                  {t("versions.v1")}
                </label>
                <input
                  type="text"
                  value={comparePair.v1}
                  onChange={(e) => setComparePair({ ...comparePair, v1: e.target.value })}
                  style={inputStyle}
                />
              </div>
              <div style={{ flex: 1 }}>
                <label style={{ display: "block", color: "#8fa8c6", fontSize: "12px", marginBottom: "4px" }}>
                  {t("versions.v2")}
                </label>
                <input
                  type="text"
                  value={comparePair.v2}
                  onChange={(e) => setComparePair({ ...comparePair, v2: e.target.value })}
                  style={inputStyle}
                />
              </div>
            </div>
            <button style={buttonStyle} onClick={runVersionComparison} disabled={isLoading}>
              <Scale size={12} />
              {isLoading ? t("versions.comparing") : t("versions.compareBtn")}
            </button>
            {compareResult && (
              <pre style={{ marginTop: "16px", background: "rgba(12, 12, 12, 0.8)", padding: "12px", borderRadius: "6px", color: "#ebf3ff", fontSize: "12px", overflow: "auto" }}>
                {JSON.stringify(compareResult, null, 2)}
              </pre>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
