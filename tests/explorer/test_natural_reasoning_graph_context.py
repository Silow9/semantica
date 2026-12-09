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


def test_prompt_budget_follows_configured_context_length():
    from semantica.explorer.natural_reasoning import prompt_char_budget

    facts = [f"uses(machine_{index:03d}, press_station_{index:03d})" for index in range(200)]
    assert prompt_char_budget(32768) == 24000
    assert prompt_char_budget(None) == 192000

    short = build_prompt("能不能开工？", facts, max_chars=prompt_char_budget(4096))
    long = build_prompt("能不能开工？", facts, max_chars=prompt_char_budget(262144))

    assert len(long) > len(short)
    assert "omitted for context limit" in short


def test_reasoning_request_follows_thinking_mode(monkeypatch):
    from semantica.explorer.natural_reasoning import generate_facts_and_rules

    calls = []

    def fake_chat(settings, prompt, max_tokens=256, system=None, extra=None, timeout=None):
        calls.append(extra)
        enabled = (extra or {}).get("chat_template_kwargs", {}).get("enable_thinking")
        if enabled is False:
            raise RuntimeError("http://llm returned HTTP 400: thinking switch rejected")
        return '{"facts": ["ready(press)"], "rules": [], "answer": "可以", "reason": "已思考", "options": []}'

    monkeypatch.setattr("semantica.explorer.natural_reasoning.chat", fake_chat)
    facts, _rules, answer, _reason, _options = generate_facts_and_rules(
        {"thinking_mode": "on", "context_length": 32768},
        "能不能开工？",
    )

    assert answer == "可以"
    assert facts == ["ready(press)"]
    assert calls[0]["chat_template_kwargs"]["enable_thinking"] is True


def test_prompt_keeps_node_details_beside_the_facts():
    prompt = build_prompt("能不能开工？", ["uses(alpha, press)"], ["- id=press name=注塑机 running=36"])

    assert "Existing graph facts you may use:\nuses(alpha, press)" in prompt
    assert "Node details for those facts:\n- id=press name=注塑机 running=36" in prompt


def test_select_bound_views_prefers_relevant_nodes_and_caps_count():
    from semantica.explorer.reasoning_node_data import select_bound_views

    session = _session()
    session.graph.add_node("orphan", "entity", content="其他台账")
    session.set_node_property(
        "orphan",
        "data_binding",
        {"source": "sql", "views": [{"id": "table", "label": "other", "table": "other", "query": ""}]},
    )
    session.set_node_property(
        "alpha",
        "data_binding",
        {"source": "sql", "views": [{"id": "table", "label": "logs", "table": "logs", "query": ""}]},
    )
    session.set_node_property(
        "press",
        "data_binding",
        {"source": "sql", "views": [{"id": "table", "label": "machines", "table": "machines", "query": ""}]},
    )

    focused = select_bound_views(session, "注塑机当前产能是多少", max_views=4)
    assert [item["node_id"] for item in focused] == ["press", "alpha"]

    broad = select_bound_views(session, "查一下整体情况", max_views=1)
    assert len(broad) == 1


def test_format_node_data_enforces_context_budget():
    from semantica.explorer.reasoning_node_data import format_node_data_for_prompt

    items = [
        {
            "node_id": "press",
            "node_label": "注塑机",
            "source": "sql",
            "view_id": "table",
            "view_label": "machines",
            "columns": [{"key": f"col_{i}", "title": f"col_{i}", "type": "string"} for i in range(15)],
            "rows": [{f"col_{i}": f"val-{row}-{i}-" + "x" * 90 for i in range(15)} for row in range(20)],
            "row_count": 20,
            "limit": 20,
            "truncated": True,
            "prompt_row_count": 0,
            "prompt_truncated": False,
            "error": "",
        }
    ]

    block = format_node_data_for_prompt(items, max_chars=900, max_rows=10, max_cols=6, max_cell_chars=24)

    assert len(block) <= 900
    assert items[0]["prompt_truncated"] is True
    assert 0 < items[0]["prompt_row_count"] <= 10
    assert "truncated for context" in block
    assert "omitted" in block


def test_natural_reasoning_queries_node_data_and_streams_it_first(monkeypatch, tmp_path):
    import json
    from starlette.testclient import TestClient
    from semantica.explorer.app import create_app

    monkeypatch.setenv("SEMANTICA_ALLOW_ANONYMOUS", "true")
    monkeypatch.setenv("SEMANTICA_DATA_DIR", str(tmp_path))

    seen_prompt_data: list[str] = []

    def fake_export(self, connection, table, limit=None, schema=None):
        rows = [{"machine": f"M-{i}", "rate": 26, "status": "running"} for i in range(1, 26)]
        return type("Table", (), {"rows": rows[:limit] if limit else rows})()

    def fake_generate(settings, text, graph_facts=None, node_notes=None, ontology_notes=None, earlier_rounds=None, node_data_notes=None):
        seen_prompt_data.append(node_data_notes or "")
        return (
            ["running_machines(注塑机-01, 25)"],
            ["IF running_machines(?x, 25) THEN ready(?x)"],
            "可以开工",
            "已查询到注塑机运行数据。",
            [],
        )

    monkeypatch.setattr("semantica.ingest.db_ingestor.DBIngestor.export_table", fake_export)
    monkeypatch.setattr("semantica.explorer.routes.enrich.generate_facts_and_rules", fake_generate)

    app = create_app()
    with TestClient(app) as client:
        client.app.state.model_settings.update("llm", "http://llm.local/v1", "test-model", "test-key")
        client.app.state.session.graph.add_node("注塑机-01", "injection_machine", "注塑机-01")
        bind = client.put(
            "/api/node-data/binding",
            json={
                "node_id": "注塑机-01",
                "binding": {
                    "source": "sql",
                    "connection": {
                        "db_type": "mysql",
                        "host": "db.internal",
                        "port": "3306",
                        "username": "reader",
                        "password": "top-secret-password",
                        "database": "plant",
                    },
                    "views": [{"id": "table", "label": "machines", "table": "machines", "query": ""}],
                },
            },
        )
        assert bind.status_code == 200

        res = client.post("/api/reason/natural", json={"text": "注塑机-01 能不能开工", "use_graph_facts": True})
        assert res.status_code == 200
        body = res.json()
        assert len(body["node_data"]) == 1
        item = body["node_data"][0]
        assert item["node_id"] == "注塑机-01"
        assert item["row_count"] == 20
        assert item["truncated"] is True
        assert item["prompt_row_count"] == 10
        assert item["prompt_truncated"] is True
        assert "top-secret-password" not in json.dumps(body)
        assert "top-secret-password" not in seen_prompt_data[0]
        assert "M-1" in seen_prompt_data[0]

        stream = client.post("/api/reason/natural/stream", json={"text": "注塑机-01 能不能开工", "use_graph_facts": True})
        assert stream.status_code == 200
        events = [json.loads(line) for line in stream.text.splitlines() if line.strip()]
        assert [event["type"] for event in events] == ["node_data", "result"]
        assert events[0]["node_data"][0]["node_id"] == "注塑机-01"
        assert events[1]["result"]["answer"] == "可以开工"

        no_graph = client.post("/api/reason/natural", json={"text": "注塑机-01 能不能开工", "use_graph_facts": False})
        assert no_graph.status_code == 200
        assert no_graph.json()["node_data"] == []


def test_natural_reasoning_continues_when_node_query_fails(monkeypatch, tmp_path):
    from starlette.testclient import TestClient
    from semantica.explorer.app import create_app
    from semantica.utils.exceptions import ProcessingError

    monkeypatch.setenv("SEMANTICA_ALLOW_ANONYMOUS", "true")
    monkeypatch.setenv("SEMANTICA_DATA_DIR", str(tmp_path))

    def broken_export(self, connection, table, limit=None, schema=None):
        raise ProcessingError(f"Cannot connect with {connection}")

    def fake_generate(settings, text, graph_facts=None, node_notes=None, ontology_notes=None, earlier_rounds=None, node_data_notes=None):
        return ([], [], "数据库暂不可用", "查询节点数据时连接失败。", [])

    monkeypatch.setattr("semantica.ingest.db_ingestor.DBIngestor.export_table", broken_export)
    monkeypatch.setattr("semantica.explorer.routes.enrich.generate_facts_and_rules", fake_generate)

    app = create_app()
    with TestClient(app) as client:
        client.app.state.model_settings.update("llm", "http://llm.local/v1", "test-model", "test-key")
        client.app.state.session.graph.add_node("注塑机-01", "injection_machine", "注塑机-01")
        client.put(
            "/api/node-data/binding",
            json={
                "node_id": "注塑机-01",
                "binding": {
                    "source": "sql",
                    "connection": {
                        "db_type": "mysql",
                        "host": "db.internal",
                        "port": "3306",
                        "username": "reader",
                        "password": "secret-password",
                        "database": "plant",
                    },
                    "views": [{"id": "table", "label": "machines", "table": "machines", "query": ""}],
                },
            },
        )
        res = client.post("/api/reason/natural", json={"text": "注塑机-01 状态", "use_graph_facts": True})
        assert res.status_code == 200
        body = res.json()
        assert body["answer"] == "数据库暂不可用"
        assert len(body["node_data"]) == 1
        assert body["node_data"][0]["error"]
        assert "secret-password" not in body["node_data"][0]["error"]


