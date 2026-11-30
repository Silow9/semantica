"""Graph context sent with a natural-language reasoning request."""

from semantica.context.context_graph import ContextGraph
from semantica.explorer.natural_reasoning import build_prompt
from semantica.explorer.routes.enrich import _graph_context
from semantica.explorer.session import GraphSession


def _session() -> GraphSession:
    graph = ContextGraph(advanced_analytics=False)
    graph.add_node("alpha", "entity", content="alpha")
    graph.add_node("press", "machine", content="注塑机", running=36, embedding=[0.1, 0.2])
    graph.add_node("idle", "entity", content="备用机")
    graph.add_edge("alpha", "idle", edge_type="unrelated")
    graph.add_edge("alpha", "press", edge_type="uses")
    graph.add_edge("idle", "press", edge_type="stands_by")
    return GraphSession(graph)


def test_question_terms_are_kept_ahead_of_earlier_edges():
    facts, notes = _graph_context(_session(), "注塑机能不能开工", fact_limit=1)

    assert facts == ["uses(alpha, press)"]
    assert any("name=注塑机" in note and "type=machine" in note and "running=36" in note for note in notes)
    assert all("embedding" not in note and "0.1" not in note for note in notes)
    assert all("(" not in note.split(" ", 1)[0] for note in notes)


def test_unmentioned_edges_keep_their_original_order():
    facts, _notes = _graph_context(_session(), "这张订单能不能接", fact_limit=2)

    assert facts == ["unrelated(alpha, idle)", "uses(alpha, press)"]


def test_prompt_keeps_node_details_beside_the_facts():
    prompt = build_prompt("能不能开工？", ["uses(alpha, press)"], ["- id=press name=注塑机 running=36"])

    assert "Existing graph facts you may use:\nuses(alpha, press)" in prompt
    assert "Node details for those facts:\n- id=press name=注塑机 running=36" in prompt
