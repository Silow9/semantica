"""Ontology vocabulary, built-in rules, and domain/range checks for natural-language reasoning.

Class and property nodes already live in the graph. This module reads them back
as facts the forward-chaining engine can use, without treating those nodes as
ordinary business edges.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Callable, Iterable, Sequence

_FACT_RE = re.compile(r"^(?P<predicate>[A-Za-z_][\w:-]*)\((?P<args>.*)\)$")
_PREDICATE_RE = re.compile(r"^[A-Za-z_][\w:-]*$")
_CLASS_TYPES = frozenset({
    "owl:Class",
    "rdfs:Class",
    "http://www.w3.org/2002/07/owl#Class",
    "http://www.w3.org/2000/01/rdf-schema#Class",
})
_PROPERTY_TYPES = frozenset({
    "owl:ObjectProperty",
    "owl:DatatypeProperty",
    "owl:AnnotationProperty",
    "owl:TransitiveProperty",
    "owl:SymmetricProperty",
    "rdfs:Property",
    "http://www.w3.org/2002/07/owl#ObjectProperty",
    "http://www.w3.org/2002/07/owl#DatatypeProperty",
    "http://www.w3.org/2002/07/owl#AnnotationProperty",
    "http://www.w3.org/2002/07/owl#TransitiveProperty",
    "http://www.w3.org/2002/07/owl#SymmetricProperty",
})
_SCHEMA_TYPES = _CLASS_TYPES | _PROPERTY_TYPES | {
    "owl:Ontology",
    "owl:NamedIndividual",
    "skos:Concept",
    "skos:ConceptScheme",
    "http://www.w3.org/2002/07/owl#Ontology",
    "http://www.w3.org/2002/07/owl#NamedIndividual",
    "http://www.w3.org/2004/02/skos/core#Concept",
    "http://www.w3.org/2004/02/skos/core#ConceptScheme",
}
_ALIGNMENT_RELATIONS = frozenset({
    "owl:equivalentClass",
    "skos:exactMatch",
    "skos:closeMatch",
})
_HIERARCHY_LIMIT = 300
_TYPE_FACT_LIMIT = 200
_PREDICATE_LIMIT = 80
_RULE_LIMIT = 60
_PROMPT_TYPE_FACTS = 40

_SUBCLASS_RULE = "IF instance_of(?x, ?child) AND subClassOf(?child, ?parent) THEN instance_of(?x, ?parent)"


@dataclass(frozen=True)
class OntologyContext:
    predicate_lines: list[str] = field(default_factory=list)
    hierarchy_facts: list[str] = field(default_factory=list)
    type_facts: list[str] = field(default_factory=list)
    builtin_rules: list[str] = field(default_factory=list)
    constraints: dict[str, tuple[frozenset[str], frozenset[str]]] = field(default_factory=dict)

    @property
    def prompt(self) -> str:
        if not self.predicate_lines and not self.hierarchy_facts and not self.type_facts:
            return ""
        parts = [
            "Ontology vocabulary. When a predicate below fits, use that name exactly in facts and rules.",
        ]
        if self.predicate_lines:
            parts.append("\n".join(self.predicate_lines))
        if self.hierarchy_facts:
            parts.append("Class hierarchy:\n" + "\n".join(self.hierarchy_facts))
        if self.type_facts:
            shown = self.type_facts[:_PROMPT_TYPE_FACTS]
            parts.append("Known instance types:\n" + "\n".join(shown))
        parts.append(
            "instance_of and subClassOf are already available to the engine. "
            "A rule written for a parent class also covers subclass instances."
        )
        return "\n\n".join(parts)


@dataclass(frozen=True)
class InferenceSplit:
    ontology_inferred: list[str]
    model_inferred: list[str]
    rejected: list[str]

    @property
    def inferred(self) -> list[str]:
        blocked = set(self.rejected)
        return [fact for fact in [*self.ontology_inferred, *self.model_inferred] if fact not in blocked]


def parse_fact(fact: str) -> tuple[str, list[str]] | None:
    match = _FACT_RE.match(" ".join((fact or "").split()))
    if not match:
        return None
    args = [arg.strip().strip('"').strip("'") for arg in match.group("args").split(",") if arg.strip()]
    return match.group("predicate"), args


def canonical_fact(fact: str) -> str | None:
    parsed = parse_fact(fact)
    if parsed is None:
        return None
    predicate, args = parsed
    return f"{predicate}({', '.join(args)})"


def canonical_rule(rule: str) -> str | None:
    cleaned = " ".join((rule or "").split())
    if not cleaned.upper().startswith("IF ") or " THEN " not in cleaned.upper():
        return None
    then_at = cleaned.upper().index(" THEN ")
    antecedent = cleaned[3:then_at]
    consequent = cleaned[then_at + 6 :]
    parts = []
    for segment in re.split(r" AND ", antecedent, flags=re.IGNORECASE):
        fact = canonical_fact(segment)
        if fact is None:
            return None
        parts.append(fact)
    conclusion = canonical_fact(consequent)
    if conclusion is None or not parts:
        return None
    return "IF " + " AND ".join(parts) + " THEN " + conclusion


def _local_name(value: str) -> str:
    text = str(value or "").strip()
    if "#" in text:
        text = text.rsplit("#", 1)[-1]
    elif text.startswith("http://") or text.startswith("https://"):
        text = text.rstrip("/").rsplit("/", 1)[-1]
    return text


def _fact_argument(value: object) -> str:
    text = " ".join(str(value or "").split())
    text = text.replace(",", " ").replace("(", " ").replace(")", " ")
    return " ".join(text.split())


def _predicate_name(value: object) -> str:
    text = _local_name(str(value or ""))
    text = re.sub(r"\W+", "_", text).strip("_")
    if not text or not _PREDICATE_RE.match(text):
        return ""
    return text


def _node_id(node: Any) -> str:
    return str(getattr(node, "node_id", "") or "")


def _node_type(node: Any) -> str:
    return str(getattr(node, "node_type", "") or "")


def _node_content(node: Any) -> str:
    return " ".join(str(getattr(node, "content", "") or "").split())


def _node_properties(node: Any) -> dict[str, Any]:
    merged: dict[str, Any] = {}
    for source in (getattr(node, "properties", None), getattr(node, "metadata", None)):
        for key, value in (source or {}).items():
            merged.setdefault(str(key), value)
    return merged


def _display_name(node: Any) -> str:
    props = _node_properties(node)
    for key in ("rdfs:label", "label", "name", "pref_label"):
        value = props.get(key)
        text = _fact_argument(value)
        if text and not text.startswith("http"):
            return text
    content = _fact_argument(_node_content(node))
    node_id = _node_id(node)
    if content and content != node_id and not content.startswith("http"):
        return content
    return _fact_argument(_local_name(node_id))


def _mentioned(question: str, *parts: object) -> bool:
    haystack = question.casefold()
    for part in parts:
        text = " ".join(str(part or "").split())
        if len(text) >= 2 and text.casefold() in haystack:
            return True
    return False


def _flag(props: dict[str, Any], name: str) -> bool:
    for key, value in props.items():
        if name not in key.casefold():
            continue
        if value is True or str(value).casefold() in {"true", "1", "yes"}:
            return True
    return False


def _unique(items: Iterable[str], limit: int) -> list[str]:
    seen: set[str] = set()
    chosen: list[str] = []
    for item in items:
        if not item or item in seen:
            continue
        seen.add(item)
        chosen.append(item)
        if len(chosen) >= limit:
            break
    return chosen


def build_ontology_context(session: Any, question: str = "", alignments: Sequence[Any] | None = None) -> OntologyContext:
    nodes = getattr(getattr(session, "graph", None), "nodes", {}) or {}
    edges = list(getattr(getattr(session, "graph", None), "edges", []) or [])
    classes: dict[str, str] = {}
    aliases: dict[str, str] = {}
    properties: dict[str, dict[str, Any]] = {}

    def remember_alias(alias: object, token: str) -> None:
        text = " ".join(str(alias or "").split())
        if len(text) < 2 or text.startswith("http"):
            return
        aliases.setdefault(text.casefold(), token)
        local = _local_name(text)
        if len(local) >= 2:
            aliases.setdefault(local.casefold(), token)

    for node in nodes.values():
        node_id = _node_id(node)
        kind = _node_type(node)
        if kind in _CLASS_TYPES:
            token = _display_name(node)
            if not token:
                continue
            classes[node_id] = token
            remember_alias(token, token)
            remember_alias(_local_name(node_id), token)
            remember_alias(_node_content(node), token)
            remember_alias(node_id, token)
        elif kind in _PROPERTY_TYPES:
            predicate = _predicate_name(_display_name(node)) or _predicate_name(_local_name(node_id))
            if not predicate:
                continue
            properties[node_id] = {
                "predicate": predicate,
                "props": _node_properties(node),
                "node_type": kind,
                "domains": [],
                "ranges": [],
                "inverses": [],
            }

    parents: dict[str, list[str]] = {}
    typed: dict[str, list[str]] = {}
    for edge in edges:
        source = str(getattr(edge, "source_id", "") or "")
        target = str(getattr(edge, "target_id", "") or "")
        edge_type = str(getattr(edge, "edge_type", "") or "")
        if edge_type in {"rdf:type", "rdf_type"} and target in classes and source not in classes and source not in properties:
            token = classes[target]
            typed.setdefault(source, [])
            if token not in typed[source]:
                typed[source].append(token)
        elif edge_type == "rdfs:subClassOf" and source in classes and target in classes:
            parents.setdefault(classes[source], [])
            if classes[target] not in parents[classes[source]]:
                parents[classes[source]].append(classes[target])
        elif edge_type == "rdfs:domain" and source in properties and target in classes:
            properties[source]["domains"].append(classes[target])
        elif edge_type == "rdfs:range" and source in properties and target in classes:
            properties[source]["ranges"].append(classes[target])
        elif edge_type == "owl:inverseOf" and source in properties and target in properties:
            properties[source]["inverses"].append(properties[target]["predicate"])

    hierarchy = [
        f"subClassOf({child}, {parent})"
        for child, parent_names in parents.items()
        for parent in parent_names
    ]
    hierarchy = _unique(hierarchy, _HIERARCHY_LIMIT)

    constraints: dict[str, tuple[frozenset[str], frozenset[str]]] = {}
    predicate_lines: list[str] = []
    rules: list[str] = []
    if hierarchy:
        rules.append(_SUBCLASS_RULE)
    ranked_properties = sorted(
        properties.values(),
        key=lambda item: (
            0 if _mentioned(question, item["predicate"], *item["domains"], *item["ranges"]) else 1,
            item["predicate"],
        ),
    )
    seen_rules: set[str] = set(rules)
    for item in ranked_properties[:_PREDICATE_LIMIT]:
        predicate = item["predicate"]
        domains = list(dict.fromkeys(item["domains"]))
        ranges = list(dict.fromkeys(item["ranges"]))
        if domains or ranges:
            constraints.setdefault(predicate, (frozenset(domains), frozenset(ranges)))
        traits = []
        props = item["props"]
        kind = str(item["node_type"])
        transitive = "Transitive" in kind or _flag(props, "transitive")
        symmetric = "Symmetric" in kind or _flag(props, "symmetric")
        if transitive:
            traits.append("transitive")
            _add_rule(seen_rules, rules, f"IF {predicate}(?a, ?b) AND {predicate}(?b, ?c) THEN {predicate}(?a, ?c)")
        if symmetric:
            traits.append("symmetric")
            _add_rule(seen_rules, rules, f"IF {predicate}(?a, ?b) THEN {predicate}(?b, ?a)")
        for inverse in dict.fromkeys(item["inverses"]):
            if not inverse or inverse == predicate:
                continue
            traits.append(f"inverse={inverse}")
            _add_rule(seen_rules, rules, f"IF {predicate}(?a, ?b) THEN {inverse}(?b, ?a)")
            _add_rule(seen_rules, rules, f"IF {inverse}(?a, ?b) THEN {predicate}(?b, ?a)")
        detail = [f"predicate {predicate}"]
        if domains:
            detail.append("domain=" + "|".join(domains))
        if ranges:
            detail.append("range=" + "|".join(ranges))
        if traits:
            detail.append(" ".join(traits))
        predicate_lines.append("- " + " ".join(detail))

    class_ids = set(classes)
    property_ids = set(properties)
    aligned = _alignment_classes(alignments or [], classes, aliases)
    type_facts: list[tuple[int, str]] = []
    for node in nodes.values():
        node_id = _node_id(node)
        if not node_id or node_id in class_ids or node_id in property_ids or _node_type(node) in _SCHEMA_TYPES:
            continue
        tokens = _instance_classes(node, aliases, aligned)
        for token in typed.get(node_id, []):
            if token not in tokens:
                tokens.append(token)
        if not tokens:
            continue
        argument = _fact_argument(node_id)
        if not argument:
            continue
        rank = 0 if _mentioned(question, node_id, _node_content(node), _node_type(node), *tokens) else 1
        for token in tokens:
            type_facts.append((rank, f"instance_of({argument}, {token})"))
    type_facts.sort(key=lambda item: item[0])
    chosen_types = _unique((fact for _rank, fact in type_facts), _TYPE_FACT_LIMIT)

    return OntologyContext(
        predicate_lines=predicate_lines,
        hierarchy_facts=hierarchy,
        type_facts=chosen_types,
        builtin_rules=rules[:_RULE_LIMIT],
        constraints=constraints,
    )


def _add_rule(seen: set[str], rules: list[str], rule: str) -> None:
    normalized = canonical_rule(rule)
    if normalized is None or normalized in seen or len(rules) >= _RULE_LIMIT:
        return
    seen.add(normalized)
    rules.append(normalized)


def _alignment_classes(
    alignments: Sequence[Any],
    classes: dict[str, str],
    aliases: dict[str, str],
) -> dict[str, set[str]]:
    """Map an entity id or a node-type label to class tokens from saved alignments."""
    by_key: dict[str, set[str]] = {}
    for item in alignments:
        relation = str(getattr(item, "relation", "") or "")
        if relation not in _ALIGNMENT_RELATIONS:
            continue
        target = str(getattr(item, "target_uri", "") or "")
        token = classes.get(target) or aliases.get(str(getattr(item, "target_label", "") or "").casefold(), "")
        if not token:
            continue
        for key in (
            str(getattr(item, "source_uri", "") or ""),
            str(getattr(item, "source_label", "") or "").casefold(),
        ):
            if key:
                by_key.setdefault(key, set()).add(token)
    return by_key


def _instance_classes(node: Any, aliases: dict[str, str], aligned: dict[str, set[str]]) -> list[str]:
    found: list[str] = []
    node_type = _node_type(node)
    for candidate in (node_type, _local_name(node_type)):
        token = aliases.get(candidate.casefold())
        if token and token not in found:
            found.append(token)
    for token in sorted(aligned.get(_node_id(node), ())):
        if token not in found:
            found.append(token)
    for token in sorted(aligned.get(node_type.casefold(), ())):
        if token not in found:
            found.append(token)
    for token in sorted(aligned.get(_local_name(node_type).casefold(), ())):
        if token not in found:
            found.append(token)
    return found


def _types_from_facts(facts: Iterable[str]) -> tuple[dict[str, set[str]], dict[str, set[str]]]:
    instances: dict[str, set[str]] = {}
    parents: dict[str, set[str]] = {}
    for fact in facts:
        parsed = parse_fact(fact)
        if parsed is None:
            continue
        predicate, args = parsed
        if predicate == "instance_of" and len(args) == 2:
            instances.setdefault(args[0], set()).add(args[1])
        elif predicate == "subClassOf" and len(args) == 2:
            parents.setdefault(args[0], set()).add(args[1])
    return instances, parents


def _expand(tokens: set[str], parents: dict[str, set[str]]) -> set[str]:
    seen = set(tokens)
    stack = list(tokens)
    while stack:
        current = stack.pop()
        for parent in parents.get(current, ()):
            if parent not in seen:
                seen.add(parent)
                stack.append(parent)
    return seen


def reject_facts(inferred: Sequence[str], known_facts: Sequence[str], ontology: OntologyContext) -> list[str]:
    """Drop inferred binary facts whose known type contradicts domain or range.

    An entity with no known type is left alone. Missing types are not violations.
    """
    instances, parents = _types_from_facts([*known_facts, *inferred, *ontology.hierarchy_facts, *ontology.type_facts])
    expanded = {entity: _expand(tokens, parents) for entity, tokens in instances.items()}
    rejected: list[str] = []
    for fact in inferred:
        parsed = parse_fact(fact)
        if parsed is None:
            continue
        predicate, args = parsed
        if len(args) != 2 or predicate not in ontology.constraints:
            continue
        domains, ranges = ontology.constraints[predicate]
        source_types = expanded.get(args[0])
        target_types = expanded.get(args[1])
        if domains and source_types is not None and source_types.isdisjoint(_expand(set(domains), parents)):
            rejected.append(fact)
            continue
        if ranges and target_types is not None and target_types.isdisjoint(_expand(set(ranges), parents)):
            rejected.append(fact)
    return rejected


def split_inference(
    base_facts: Sequence[str],
    model_rules: Sequence[str],
    ontology: OntologyContext,
    infer: Callable[[list[str], list[str]], list[str]],
) -> InferenceSplit:
    facts = _unique(
        [item for item in (canonical_fact(fact) for fact in [*base_facts, *ontology.hierarchy_facts, *ontology.type_facts]) if item],
        limit=10_000,
    )
    ontology_rules = [item for item in (canonical_rule(rule) for rule in ontology.builtin_rules) if item]
    rules = [item for item in (canonical_rule(rule) for rule in model_rules) if item]
    ontology_inferred = [_canonical_or_original(fact) for fact in (infer(facts, ontology_rules) if ontology_rules else [])]
    ontology_keys = set(ontology_inferred)
    combined = infer(facts, [*ontology_rules, *rules]) if ontology_rules or rules else []
    model_inferred: list[str] = []
    seen = set(ontology_keys)
    for fact in combined:
        key = _canonical_or_original(fact)
        if key in seen:
            continue
        seen.add(key)
        model_inferred.append(key)
    ontology_inferred = _unique(ontology_inferred, 500)
    model_inferred = _unique(model_inferred, 500)
    rejected = reject_facts([*ontology_inferred, *model_inferred], facts, ontology)
    return InferenceSplit(
        ontology_inferred=ontology_inferred,
        model_inferred=model_inferred,
        rejected=rejected,
    )


def _canonical_or_original(fact: str) -> str:
    return canonical_fact(fact) or " ".join(str(fact).split())
