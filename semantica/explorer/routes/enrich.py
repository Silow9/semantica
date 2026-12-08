"""
Enrichment and reasoning routes.
"""

import asyncio
import json
import logging
import re
from typing import Dict, List, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import ValidationError

from ..dependencies import get_session
from ..model_settings import ModelSettingsStore
from ..natural_reasoning import (
    format_earlier_rounds,
    generate_facts_and_rules,
    node_data_char_budget,
    summarize_session_title,
)
from ..ontology_reasoning import OntologyContext, build_ontology_context, canonical_fact, split_inference
from ..reasoning_node_data import format_node_data_for_prompt, query_reasoning_node_data
from ..schemas import (
    DedupRequest,
    DedupResponse,
    EnrichExtractRequest,
    EnrichExtractResponse,
    LinkPredictionRequest,
    LinkPredictionResponse,
    MergeRequest,
    MergeResponse,
    NaturalReasoningRequest,
    NaturalReasoningResponse,
    SessionTitleRequest,
    SessionTitleResponse,
    ReasoningRequest,
    ReasoningResponse,
)
from ..session import GraphSession
from .model_settings import get_model_settings

router = APIRouter(tags=["Enrichment"])
logger = logging.getLogger(__name__)
_FACT_RE = re.compile(r"^(?P<predicate>[A-Za-z_][\w:-]*)\((?P<args>.*)\)$")

# SECURITY: Cap the candidate pool loaded by link prediction to prevent a
# single request from exhausting server memory (CWE-770).  Without a cap the
# endpoint calls session.get_nodes(limit=999_999) and scores every node in
# O(N^2), consuming ~1.6 GB RAM at the maximum limit (measured via
# tracemalloc at 1.7 KB/node with 128-dim embeddings; see poc_runner.py).
# Mirrors the SPARQL DoS fix from PR #898 (50k cap + semaphore).
#
# NOTE: session.get_nodes()/get_edges() (paginate_nodes/paginate_edges)
# normalize the *entire* matching set before applying `limit` -- passing
# limit=_LINK_PREDICTION_MAX_NODES does not bound that work. The `total`
# they return can only be checked *after* paying that full cost. To actually
# reject an oversized graph before doing that work, check session.get_raw_counts()
# (O(1) collection lengths) first -- see predict_links() below.
_LINK_PREDICTION_MAX_NODES = 10_000
_LINK_PREDICTION_MAX_EDGES = 50_000
_link_prediction_semaphore = asyncio.Semaphore(2)
_NATURAL_REASONING_GRAPH_FACTS = 1000
_NODE_NOTE_CHARS = 160
_NODE_PROPERTY_CHARS = 80
_NODE_PROPERTY_LIMIT = 6
_GENERIC_NODE_TYPES = {"", "entity", "node", "thing"}
_STRUCTURAL_PREDICATES = {"instance_of", "subClassOf"}
_INFERENCE_ROUNDS = 20
_SKIP_NODE_PROPERTY_KEYS = {
    "content",
    "text",
    "label",
    "name",
    "x",
    "y",
    "z",
    "embedding",
    "embeddings",
    "vector",
    "vectors",
    "valid_from",
    "valid_until",
}


def _safe_dict(obj) -> dict:
    if isinstance(obj, dict):
        return obj
    if hasattr(obj, "__dict__"):
        return {key: value for key, value in obj.__dict__.items() if not key.startswith("_")}
    return {"value": str(obj)}


def _parse_fact(fact: str) -> Optional[Tuple[str, List[str]]]:
    match = _FACT_RE.match((fact or "").strip())
    if not match:
        return None
    args = [arg.strip().strip('"').strip("'") for arg in match.group("args").split(",") if arg.strip()]
    return match.group("predicate"), args


def _parse_rule(rule: str) -> Optional[Tuple[List[Tuple[str, List[str]]], Tuple[str, List[str]]]]:
    cleaned = (rule or "").strip()
    if not cleaned.upper().startswith("IF ") or " THEN " not in cleaned.upper():
        return None
    upper = cleaned.upper()
    then_index = upper.index(" THEN ")
    antecedent_text = cleaned[3:then_index]
    consequent_text = cleaned[then_index + 6 :]
    antecedents = []
    for segment in re.split(r" AND ", " ".join(antecedent_text.split()), flags=re.IGNORECASE):
        parsed = _parse_fact(segment)
        if parsed is None:
            return None
        antecedents.append(parsed)
    consequent = _parse_fact(consequent_text)
    if consequent is None:
        return None
    return antecedents, consequent


def _token_is_variable(token: str) -> bool:
    return token.startswith("?")


def _match_pattern(pattern: Tuple[str, List[str]], fact: Tuple[str, List[str]], bindings: Dict[str, str]) -> Optional[Dict[str, str]]:
    pattern_predicate, pattern_args = pattern
    fact_predicate, fact_args = fact
    if pattern_predicate != fact_predicate or len(pattern_args) != len(fact_args):
        return None

    next_bindings = dict(bindings)
    for pattern_arg, fact_arg in zip(pattern_args, fact_args):
        if _token_is_variable(pattern_arg):
            bound_value = next_bindings.get(pattern_arg)
            if bound_value is None:
                next_bindings[pattern_arg] = fact_arg
            elif bound_value != fact_arg:
                return None
        elif pattern_arg != fact_arg:
            return None
    return next_bindings


def _instantiate(pattern: Tuple[str, List[str]], bindings: Dict[str, str]) -> str:
    predicate, args = pattern
    resolved = [bindings.get(arg, arg) for arg in args]
    return f"{predicate}({', '.join(resolved)})"


def _run_fallback_reasoner(facts: List[str], rules: List[str]) -> List[str]:
    parsed_facts = [parsed for parsed in (_parse_fact(fact) for fact in facts) if parsed is not None]
    inferred: List[str] = []
    known = set(facts)

    for _round in range(_INFERENCE_ROUNDS):
        added = False
        for rule in rules:
            parsed_rule = _parse_rule(rule)
            if parsed_rule is None:
                continue
            antecedents, consequent = parsed_rule
            bindings_list: List[Dict[str, str]] = [{}]
            for antecedent in antecedents:
                next_bindings: List[Dict[str, str]] = []
                for bindings in bindings_list:
                    for fact in parsed_facts:
                        matched = _match_pattern(antecedent, fact, bindings)
                        if matched is not None:
                            next_bindings.append(matched)
                bindings_list = next_bindings
                if not bindings_list:
                    break
            for bindings in bindings_list:
                candidate = _instantiate(consequent, bindings)
                if candidate not in known:
                    known.add(candidate)
                    inferred.append(candidate)
                    parsed = _parse_fact(candidate)
                    if parsed is not None:
                        parsed_facts.append(parsed)
                    added = True
        if not added:
            break
    return inferred


def _apply_inferred_edges(
    session: GraphSession,
    inferred_facts: List[str],
    body: ReasoningRequest,
) -> int:
    added_edges = 0
    for fact in inferred_facts:
        parsed = _parse_fact(fact)
        if parsed is None:
            continue
        predicate, args = parsed
        if len(args) != 2:
            continue
        source, target = args
        if session.get_node(source) is None:
            session.add_node(source, "entity", content=source)
        if session.get_node(target) is None:
            session.add_node(target, "entity", content=target)
        edge_type = body.inferred_edge_type or predicate
        session.add_edge(
            source,
            target,
            edge_type=edge_type,
            inferred=True,
            inferred_from=fact,
            reasoning_mode=body.mode,
            rules=list(body.rules),
        )
        added_edges += 1
    return added_edges


@router.post("/api/enrich/extract", response_model=EnrichExtractResponse)
async def extract_entities(
    body: EnrichExtractRequest,
    session: GraphSession = Depends(get_session),
):
    try:
        from ...semantic_extract import NamedEntityRecognizer, RelationExtractor
    except ImportError:
        raise HTTPException(
            status_code=503,
            detail="semantic_extract module not available. Ensure spacy and transformers are installed.",
        )

    recognizer = NamedEntityRecognizer(confidence_threshold=0.7)
    extractor = RelationExtractor(confidence_threshold=0.6)

    entities = await asyncio.to_thread(recognizer.extract_entities, body.text)

    ent_list = entities if isinstance(entities, list) else getattr(entities, "entities", [])

    relations = await asyncio.to_thread(
        extractor.extract_relations, body.text, ent_list
    )

    rel_list = relations if isinstance(relations, list) else getattr(relations, "relations", [])

    return EnrichExtractResponse(
        entities=[_safe_dict(entity) for entity in ent_list],
        relations=[_safe_dict(relation) for relation in rel_list],
    )


@router.post("/api/enrich/links", response_model=LinkPredictionResponse)
async def predict_links(
    body: LinkPredictionRequest,
    session: GraphSession = Depends(get_session),
):
    predictor = session.link_predictor
    if predictor is None:
        raise HTTPException(status_code=503, detail="LinkPredictor not available; KG extras may not be installed.")

    node = await asyncio.to_thread(session.get_node, body.node_id)
    if node is None:
        raise HTTPException(status_code=404, detail=f"Node '{body.node_id}' not found")

    # SECURITY: Acquire semaphore BEFORE loading data so concurrent requests
    # cannot pile up expensive threadpool work and memory pressure (Qodo #2).
    async with _link_prediction_semaphore:
        # SECURITY: Reject an oversized graph using the O(1) raw collection
        # lengths BEFORE calling get_nodes()/get_edges(), which normalize the
        # *entire* matching set before applying `limit` -- checking `total`
        # only after that call still pays the full O(graph size) cost the cap
        # is meant to avoid.
        total_nodes, total_edges = await asyncio.to_thread(session.get_raw_counts)
        if total_nodes > _LINK_PREDICTION_MAX_NODES:
            raise HTTPException(
                status_code=413,
                detail=(
                    f"Graph has {total_nodes:,} nodes; link prediction is capped at "
                    f"{_LINK_PREDICTION_MAX_NODES:,} nodes to prevent memory exhaustion. "
                    "Use the graph search endpoint for large graphs."
                ),
            )
        if total_edges > _LINK_PREDICTION_MAX_EDGES:
            raise HTTPException(
                status_code=413,
                detail=(
                    f"Graph has {total_edges:,} edges; link prediction is capped at "
                    f"{_LINK_PREDICTION_MAX_EDGES:,} edges to prevent memory exhaustion. "
                    "Use the graph search endpoint for large graphs."
                ),
            )

        # SECURITY: Load at most _LINK_PREDICTION_MAX_NODES candidates.
        # The hardcoded limit in the original code consumed ~1.6 GB RAM
        # per request and had no concurrency guard, making it trivially DoS-able.
        nodes, _ = await asyncio.to_thread(session.get_nodes, skip=0, limit=_LINK_PREDICTION_MAX_NODES)

        # Load edges specific to the queried node rather than a globally
        # truncated page — avoids missing neighbours when the node's edges
        # fall outside the first page (Qodo #3).
        edges_out, _ = await asyncio.to_thread(
            session.get_edges, source=body.node_id, skip=0, limit=_LINK_PREDICTION_MAX_NODES,
        )
        edges_in, _ = await asyncio.to_thread(
            session.get_edges, target=body.node_id, skip=0, limit=_LINK_PREDICTION_MAX_NODES,
        )

        existing_neighbors = {
            edge.get("target") for edge in edges_out
        } | {
            edge.get("source") for edge in edges_in
        }

        def _score_all() -> list:
            results = []
            for candidate_node in nodes:
                candidate_id = candidate_node.get("id")
                if not candidate_id or candidate_id == body.node_id or candidate_id in existing_neighbors:
                    continue
                if body.candidate_type and candidate_node.get("type") != body.candidate_type:
                    continue
                try:
                    score = predictor.score_link(session.graph, body.node_id, candidate_id)
                except Exception:
                    continue
                if score >= body.min_score:
                    results.append(
                        {
                            "target": candidate_id,
                            "score": score,
                            "type": candidate_node.get("type", "entity"),
                            "label": candidate_node.get("content", candidate_id),
                        }
                    )
            results.sort(key=lambda item: item["score"], reverse=True)
            return results

        scored = await asyncio.to_thread(_score_all)
    return LinkPredictionResponse(node_id=body.node_id, predictions=scored[: body.top_n])


@router.post("/api/enrich/dedup", response_model=DedupResponse)
async def detect_duplicates(
    body: DedupRequest,
    session: GraphSession = Depends(get_session),
):
    try:
        from ...deduplication import DuplicateDetector

        detector = DuplicateDetector()
        nodes, _ = await asyncio.to_thread(session.get_nodes, skip=0, limit=999_999)
        entities = [
            {"id": node.get("id"), "text": node.get("content", node.get("id", "")), "type": node.get("type", "entity")}
            for node in nodes
        ]
        duplicates = await asyncio.to_thread(detector.detect_duplicates, entities, threshold=body.threshold)
        duplicate_list = duplicates if isinstance(duplicates, list) else getattr(duplicates, "duplicates", [])
        # DuplicatePair normalizes the candidate keys to the shape the Entity
        # Resolution tab parses and validates that it is actually present.
        return DedupResponse(
            duplicates=[_safe_dict(item) for item in duplicate_list],
            total_flagged=len(duplicate_list),
        )
    except ImportError:
        raise HTTPException(status_code=503, detail="Deduplication module not available.")
    except ValidationError as exc:
        # A pair that carries neither the canonical nor the legacy spelling is
        # a server-side contract break (issue #1592), not a bad request. Fail
        # loudly here instead of shipping rows the UI renders as 0% with empty
        # ids, which is how #1585 went unnoticed.
        logger.exception("Dedup response violated the DuplicatePair contract")
        raise HTTPException(
            status_code=500,
            detail=f"Dedup response violated the DuplicatePair contract: {exc}",
        ) from exc
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"Dedup scan failed: {exc}")


def _infer_facts(facts: List[str], rules: List[str]) -> List[str]:
    inferred_facts: List[str] = []
    try:
        from ...reasoning.reasoner import Reasoner

        reasoner = Reasoner()
        inferred = reasoner.infer_facts(facts, rules)
        if isinstance(inferred, list):
            inferred_facts = [str(item) for item in inferred]
    except Exception:
        inferred_facts = []
    if not inferred_facts:
        inferred_facts = _run_fallback_reasoner(facts, rules)
    return inferred_facts


async def _reason(body: ReasoningRequest, session: GraphSession) -> ReasoningResponse:
    inferred_facts = await asyncio.to_thread(_infer_facts, body.facts, body.rules)

    added_edges = 0
    if body.apply_to_graph and inferred_facts:
        added_edges = await asyncio.to_thread(_apply_inferred_edges, session, inferred_facts, body)

    return ReasoningResponse(
        inferred_facts=inferred_facts,
        rules_fired=len(inferred_facts),
        added_edges=added_edges,
        mutated=added_edges > 0,
    )


@router.post("/api/reason", response_model=ReasoningResponse)
async def run_reasoning(
    body: ReasoningRequest,
    session: GraphSession = Depends(get_session),
):
    return await _reason(body, session)


def _mentioned(question: str, *parts: object) -> bool:
    haystack = question.casefold()
    for part in parts:
        text = " ".join(str(part or "").split())
        if len(text) >= 2 and text.casefold() in haystack:
            return True
    return False


def _edge_relevance(edge, nodes: Dict[str, object], question: str) -> int:
    if not question.strip():
        return 0
    score = 0
    for node_id in (str(edge.source_id), str(edge.target_id)):
        node = nodes.get(node_id)
        content = getattr(node, "content", "") if node is not None else ""
        node_type = getattr(node, "node_type", "") if node is not None else ""
        if _mentioned(question, node_id, content):
            score += 2
        elif node_type.casefold() not in _GENERIC_NODE_TYPES and _mentioned(question, node_type):
            score += 1
    edge_type = str(edge.edge_type or "")
    if edge_type.casefold() not in {"", "related_to"} and _mentioned(question, edge_type):
        score += 1
    return score


def _brief_properties(node) -> str:
    merged: Dict[str, object] = {}
    for source in (getattr(node, "properties", None), getattr(node, "metadata", None)):
        for key, value in (source or {}).items():
            merged.setdefault(str(key), value)
    chunks: List[str] = []
    for key, value in merged.items():
        lowered = key.casefold()
        if lowered in _SKIP_NODE_PROPERTY_KEYS or "embed" in lowered or "vector" in lowered:
            continue
        if isinstance(value, (dict, list, tuple, set)):
            continue
        text = " ".join(str(value).split())
        if not text or len(text) > _NODE_PROPERTY_CHARS:
            continue
        chunks.append(f"{key}={text}")
        if len(chunks) >= _NODE_PROPERTY_LIMIT:
            break
    return "; ".join(chunks)


def _node_note(node) -> Optional[str]:
    node_id = str(getattr(node, "node_id", "") or "")
    label = " ".join(str(getattr(node, "content", "") or "").split())
    node_type = " ".join(str(getattr(node, "node_type", "") or "").split())
    properties = _brief_properties(node)
    label_is_id = not label or label == node_id
    type_is_generic = node_type.casefold() in _GENERIC_NODE_TYPES
    if label_is_id and type_is_generic and not properties:
        return None
    parts = [f"- id={node_id}"]
    if not label_is_id:
        parts.append(f"name={label[:_NODE_NOTE_CHARS]}")
    if node_type and not type_is_generic:
        parts.append(f"type={node_type}")
    if properties:
        parts.append(properties)
    return " ".join(parts)


def _graph_context(
    session: GraphSession,
    question: str = "",
    fact_limit: int = _NATURAL_REASONING_GRAPH_FACTS,
) -> Tuple[List[str], List[str]]:
    """Logic facts for the rule engine, plus readable notes the model can use."""
    nodes = session.graph.nodes
    ranked = [
        edge
        for _, edge in sorted(
            enumerate(session.graph.edges),
            key=lambda item: (-_edge_relevance(item[1], nodes, question), item[0]),
        )
    ]
    facts: List[str] = []
    notes: List[str] = []
    seen: set[str] = set()
    for edge in ranked:
        if len(facts) >= fact_limit:
            break
        source, target = str(edge.source_id), str(edge.target_id)
        if any(char in source + target for char in ",()"):
            continue
        predicate = re.sub(r"\W+", "_", str(edge.edge_type or "related_to")).strip("_") or "related_to"
        facts.append(f"{predicate}({source}, {target})")
        for node_id in (source, target):
            if node_id in seen:
                continue
            seen.add(node_id)
            node = nodes.get(node_id)
            if node is None:
                continue
            note = _node_note(node)
            if note:
                notes.append(note)
    return facts, notes


@router.post("/api/reason/title", response_model=SessionTitleResponse)
async def summarize_reasoning_title(
    body: SessionTitleRequest,
    models: ModelSettingsStore = Depends(get_model_settings),
):
    if not models.is_configured("llm"):
        raise HTTPException(status_code=503, detail="LLM endpoint is not configured.")
    try:
        title = await asyncio.to_thread(summarize_session_title, models.resolved("llm"), body.text)
    except Exception as exc:
        logger.warning("Session title summary failed: %s", exc)
        raise HTTPException(status_code=502, detail=str(exc)[:400]) from exc
    return SessionTitleResponse(title=title)


def _writable_facts(facts: List[str]) -> List[str]:
    chosen: List[str] = []
    for fact in facts:
        parsed = _parse_fact(fact)
        if parsed is None or parsed[0] in _STRUCTURAL_PREDICATES or len(parsed[1]) != 2:
            continue
        chosen.append(fact)
    return chosen


def _saved_alignments(request: Request) -> list:
    from .ontology import _get_alignment_store

    return list(_get_alignment_store(request).values())


def _reasoning_query_text(body: NaturalReasoningRequest) -> str:
    parts = [body.text]
    if body.chosen_option:
        parts.append(body.chosen_option)
    if body.turns:
        last_question = body.turns[-1].question
        if last_question:
            parts.append(last_question)
    return " ".join(parts)


async def _prepare_natural_reasoning(
    body: NaturalReasoningRequest,
    request: Request,
    session: GraphSession,
    context_length: int | None = None,
):
    query_text = _reasoning_query_text(body)
    graph_facts, node_notes = (
        await asyncio.to_thread(_graph_context, session, query_text) if body.use_graph_facts else ([], [])
    )
    node_data_items = (
        await query_reasoning_node_data(request, session, query_text) if body.use_graph_facts else []
    )
    node_data_prompt = (
        format_node_data_for_prompt(node_data_items, max_chars=node_data_char_budget(context_length))
        if node_data_items
        else ""
    )

    ontology = OntologyContext()
    if body.use_ontology:
        alignments = _saved_alignments(request)
        ontology = await asyncio.to_thread(build_ontology_context, session, query_text, alignments)
    turns = [
        {
            "question": turn.question,
            "answer": turn.answer,
            "chosen_option": turn.chosen_option,
            "inferred_facts": turn.inferred_facts[:20],
        }
        for turn in body.turns[-6:]
    ]
    if turns and body.chosen_option and not turns[-1]["chosen_option"]:
        turns[-1]["chosen_option"] = body.chosen_option
    assumption = canonical_fact(body.chosen_assumption) or ""
    earlier = format_earlier_rounds(turns, assumption)
    return graph_facts, node_notes, node_data_items, node_data_prompt, ontology, assumption, earlier


async def _complete_natural_reasoning(
    body: NaturalReasoningRequest,
    session: GraphSession,
    models: ModelSettingsStore,
    prepared,
) -> NaturalReasoningResponse:
    graph_facts, node_notes, node_data_items, node_data_prompt, ontology, assumption, earlier = prepared
    try:
        facts, rules, answer, reason, options = await asyncio.to_thread(
            generate_facts_and_rules,
            models.resolved("llm"),
            body.text,
            graph_facts,
            node_notes,
            ontology.prompt,
            earlier,
            node_data_prompt,
        )
    except Exception as exc:
        logger.warning("Natural-language reasoning failed: %s", exc)
        raise HTTPException(status_code=502, detail=str(exc)[:400]) from exc

    base_facts = [*graph_facts, *facts]
    if assumption:
        base_facts.append(assumption)
    split = await asyncio.to_thread(split_inference, base_facts, rules, ontology, _infer_facts)
    blocked = set(split.rejected)
    writable = _writable_facts([fact for fact in split.inferred if fact not in blocked])
    added_edges = 0
    if body.apply_to_graph and writable:
        added_edges = await asyncio.to_thread(
            _apply_inferred_edges,
            session,
            writable,
            ReasoningRequest(facts=base_facts, rules=rules, apply_to_graph=True),
        )
    return NaturalReasoningResponse(
        inferred_facts=split.inferred,
        rules_fired=len(split.inferred),
        added_edges=added_edges,
        mutated=added_edges > 0,
        facts=facts,
        rules=rules,
        answer=answer,
        reason=reason,
        options=options,
        ontology_facts=[*ontology.hierarchy_facts, *ontology.type_facts],
        ontology_rules=ontology.builtin_rules,
        ontology_inferred=[fact for fact in split.ontology_inferred if fact not in blocked],
        model_inferred=[fact for fact in split.model_inferred if fact not in blocked],
        rejected_facts=split.rejected,
        node_data=node_data_items,
    )


@router.post("/api/reason/natural", response_model=NaturalReasoningResponse)
async def run_natural_reasoning(
    body: NaturalReasoningRequest,
    request: Request,
    session: GraphSession = Depends(get_session),
    models: ModelSettingsStore = Depends(get_model_settings),
):
    if not models.is_configured("llm"):
        raise HTTPException(status_code=503, detail="LLM endpoint is not configured.")
    prepared = await _prepare_natural_reasoning(
        body, request, session, models.resolved("llm").get("context_length")
    )
    return await _complete_natural_reasoning(body, session, models, prepared)


@router.post("/api/reason/natural/stream")
async def stream_natural_reasoning(
    body: NaturalReasoningRequest,
    request: Request,
    session: GraphSession = Depends(get_session),
    models: ModelSettingsStore = Depends(get_model_settings),
):
    if not models.is_configured("llm"):
        raise HTTPException(status_code=503, detail="LLM endpoint is not configured.")

    async def events():
        try:
            prepared = await _prepare_natural_reasoning(
                body, request, session, models.resolved("llm").get("context_length")
            )
            node_data_items = prepared[2]
            yield json.dumps({"type": "node_data", "node_data": node_data_items}, ensure_ascii=False) + "\n"
            result = await _complete_natural_reasoning(body, session, models, prepared)
            yield json.dumps({"type": "result", "result": result.model_dump()}, ensure_ascii=False) + "\n"
        except HTTPException as exc:
            yield json.dumps({"type": "error", "status": exc.status_code, "detail": exc.detail}, ensure_ascii=False) + "\n"
        except Exception as exc:
            logger.warning("Streaming natural-language reasoning failed: %s", exc)
            yield json.dumps({"type": "error", "status": 502, "detail": str(exc)[:400]}, ensure_ascii=False) + "\n"

    return StreamingResponse(
        events(),
        media_type="application/x-ndjson",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.post("/api/enrich/merge", response_model=MergeResponse)
async def merge_nodes(
    body: MergeRequest,
    session: GraphSession = Depends(get_session),
):
    primary_id = body.primary_id
    duplicate_ids = body.duplicate_ids

    node = await asyncio.to_thread(session.get_node, primary_id)
    if node is None:
        raise HTTPException(status_code=404, detail=f"Primary node '{primary_id}' not found")

    def _do_merge() -> tuple[list[str], int]:
        removed: list[str] = []
        edges_updated = 0
        graph = session.graph

        for duplicate_id in duplicate_ids:
            if duplicate_id == primary_id or duplicate_id not in graph:
                continue

            duplicate_node = graph.nodes.get(duplicate_id)
            primary_node = graph.nodes.get(primary_id)
            if duplicate_node and primary_node:
                for key, value in (duplicate_node.properties or {}).items():
                    if key not in (primary_node.properties or {}):
                        primary_node.properties[key] = value
                        primary_node.metadata[key] = value

            edges_to_add = []
            retained_edges = []
            for edge in list(graph.edges):
                if edge.source_id == duplicate_id or edge.target_id == duplicate_id:
                    new_source = primary_id if edge.source_id == duplicate_id else edge.source_id
                    new_target = primary_id if edge.target_id == duplicate_id else edge.target_id
                    if new_source != new_target:
                        edges_to_add.append(
                            {
                                "source_id": new_source,
                                "target_id": new_target,
                                "type": edge.edge_type,
                                "weight": edge.weight,
                                "properties": edge.metadata,
                            }
                        )
                        edges_updated += 1
                else:
                    retained_edges.append(edge)

            graph.edges = retained_edges
            graph._adjacency.pop(duplicate_id, None)
            for adjacency in graph._adjacency.values():
                adjacency[:] = [edge for edge in adjacency if edge.target_id != duplicate_id]
            graph.edge_type_index.clear()
            for edge in graph.edges:
                graph.edge_type_index[edge.edge_type].append(edge)

            old_type = graph.nodes[duplicate_id].node_type
            graph.node_type_index.get(old_type, set()).discard(duplicate_id)
            del graph.nodes[duplicate_id]
            removed.append(duplicate_id)

            if edges_to_add:
                graph.add_edges(edges_to_add)

        return removed, edges_updated

    removed_ids, edges_updated = await asyncio.to_thread(_do_merge)
    if removed_ids:
        await asyncio.to_thread(session.rebuild_search_index)
    return MergeResponse(merged_into=primary_id, removed_ids=removed_ids, edges_updated=edges_updated)
