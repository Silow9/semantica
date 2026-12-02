"""Ontology context, built-in rules, and domain checks for natural-language reasoning."""

from semantica.context.context_graph import ContextGraph
from semantica.explorer.natural_reasoning import _options, build_prompt, format_earlier_rounds
from semantica.explorer.ontology_reasoning import build_ontology_context, split_inference
from semantica.explorer.routes.enrich import _run_fallback_reasoner, _writable_facts
from semantica.explorer.routes.ontology import _convert_ontology_to_graph
from semantica.explorer.session import GraphSession


class _Alignment:
    def __init__(self, source_uri, source_label, target_uri, target_label, relation):
        self.source_uri = source_uri
        self.source_label = source_label
        self.target_uri = target_uri
        self.target_label = target_label
        self.relation = relation


def _session() -> GraphSession:
    graph = ContextGraph(advanced_analytics=False)
    graph.add_node("Drug", "owl:Class", content="Drug")
    graph.add_node("Antibiotic", "owl:Class", content="Antibiotic")
    graph.add_node("Disease", "owl:Class", content="Disease")
    graph.add_node("Machine", "owl:Class", content="Machine")
    graph.add_node("Batch", "owl:Class", content="Batch")
    graph.add_node("amox", "Antibiotic", content="阿莫西林")
    graph.add_node("flu", "Disease", content="流感")
    graph.add_node("press", "Machine", content="注塑机")
    graph.add_node("batch-1", "entity", content="一批货")
    graph.add_node("treats", "owl:ObjectProperty", content="treats")
    graph.add_node("treated_by", "owl:ObjectProperty", content="treated_by")
    graph.add_node("located_in", "owl:ObjectProperty", content="located_in")
    graph.nodes["located_in"].properties["owl:transitive"] = True
    graph.add_edge("Antibiotic", "Drug", edge_type="rdfs:subClassOf")
    graph.add_edge("treats", "Drug", edge_type="rdfs:domain")
    graph.add_edge("treats", "Disease", edge_type="rdfs:range")
    graph.add_edge("treats", "treated_by", edge_type="owl:inverseOf")
    return GraphSession(graph)


def test_context_links_node_types_alignments_and_property_traits():
    alignment = _Alignment("batch-1", "一批货", "Batch", "Batch", "owl:equivalentClass")
    context = build_ontology_context(_session(), "阿莫西林", [alignment])

    assert "subClassOf(Antibiotic, Drug)" in context.hierarchy_facts
    assert "instance_of(amox, Antibiotic)" in context.type_facts
    assert "instance_of(batch-1, Batch)" in context.type_facts
    assert any(line.startswith("- predicate treats") and "domain=Drug" in line and "inverse=treated_by" in line for line in context.predicate_lines)
    assert any("located_in(?a, ?b) AND located_in(?b, ?c)" in rule for rule in context.builtin_rules)
    assert any(rule.startswith("IF treats(?a, ?b) THEN treated_by(?b, ?a)") for rule in context.builtin_rules)
    assert "treats" in context.constraints


def test_subclass_rule_feeds_model_rules_and_domain_blocks_a_mismatch():
    context = build_ontology_context(_session(), "阿莫西林")
    split = split_inference(
        ["treats(amox, flu)"],
        [
            "IF instance_of(?x, Drug) THEN available(?x)",
            "IF instance_of(?x, Machine) THEN treats(?x, flu)",
        ],
        context,
        _run_fallback_reasoner,
    )

    assert "instance_of(amox, Drug)" in split.ontology_inferred
    assert "treated_by(flu, amox)" in split.ontology_inferred
    assert "available(amox)" in split.model_inferred
    assert "treats(press, flu)" in split.rejected
    assert "treats(press, flu)" not in split.inferred
    assert "instance_of(amox, Drug)" not in _writable_facts(split.inferred)
    assert "treated_by(flu, amox)" in _writable_facts(split.inferred)


def test_transitive_property_chains():
    context = build_ontology_context(_session(), "")
    split = split_inference(
        ["located_in(workshop, plant)", "located_in(plant, city)"],
        [],
        context,
        _run_fallback_reasoner,
    )

    assert "located_in(workshop, city)" in split.ontology_inferred


def test_prompt_carries_ontology_vocabulary_and_earlier_rounds():
    rounds = format_earlier_rounds(
        [{
            "question": "这张订单能不能接",
            "answer": "不能直接接",
            "chosen_option": "启用备用机",
            "inferred_facts": ["need_spare(order)"],
        }],
        "use(order, spare)",
    )
    prompt = build_prompt("启用备用机", ["uses(alpha, press)"], None, "predicate treats", rounds)

    assert "Earlier rounds" in prompt
    assert "启用备用机" in prompt
    assert "use(order, spare)" in prompt
    assert "predicate treats" in prompt
    options = _options([
        {"label": "启用备用机", "detail": "投入备用机", "assumption": "use(order, spare)"},
        {"label": "放弃", "assumption": "not a fact"},
    ])
    assert options[0]["assumption"] == "use(order, spare)"
    assert options[1]["assumption"] == ""


def test_converter_keeps_transitive_and_inverse():
    onto = "http://example.org/onto"
    nodes, edges = _convert_ontology_to_graph({
        "uri": onto,
        "name": "Example",
        "classes": [],
        "properties": [
            {
                "uri": f"{onto}#locatedIn",
                "name": "locatedIn",
                "type": "object",
                "characteristics": ["TransitiveProperty"],
                "inverse": f"{onto}#contains",
            },
        ],
    })

    stored = next(node for node in nodes if node["id"].endswith("locatedIn"))
    assert stored["properties"]["owl:transitive"] is True
    assert any(edge["type"] == "owl:inverseOf" and edge["target"].endswith("contains") for edge in edges)
