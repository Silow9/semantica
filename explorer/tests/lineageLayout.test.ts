import assert from "node:assert/strict";
import test from "node:test";

import { setLocale, t } from "../src/i18n/index.ts";
import {
  buildLineageElements,
  undirectedEdgeGeometry,
} from "../src/workspaces/LineageWorkspace/lineageLayout.ts";
import { translateRelationType } from "../src/workspaces/GraphWorkspace/graphTermLabels.ts";

const nodes = [
  { id: "doc", label: "Source doc", prov_type: "Entity", parent_id: "group_entity" },
  { id: "chunk", label: "Chunk", prov_type: "Entity", parent_id: "group_entity" },
  { id: "person", label: "Ada", prov_type: "Agent", parent_id: "group_agent" },
];

const edges = [
  { id: "doc-chunk-upstream", source: "doc", target: "chunk", label: "wasDerivedFrom" },
];

test("lineage network keeps locale text and spreads nodes instead of a single row", () => {
  setLocale("zh");
  const zh = buildLineageElements(nodes, edges, t, (label) => translateRelationType(label, "zh"));
  const source = zh.nodes.find((node) => node.id === "doc");
  const derived = zh.nodes.find((node) => node.id === "chunk");
  const person = zh.nodes.find((node) => node.id === "person");

  assert.equal(zh.nodes.length, 3);
  assert.equal(source?.data.label, "Source doc\n(实体)");
  assert.equal(person?.className, "lineage-prov-agent");
  assert.equal(zh.edges[0]?.label, "派生自");
  assert.equal(zh.edges[0]?.data.curve, 0);
  assert.equal(zh.edges[0]?.sourceHandle?.endsWith("-out"), true);
  assert.equal(zh.edges[0]?.targetHandle?.endsWith("-in"), true);
  assert.ok(source && derived && person);
  const ys = [source.position.y, derived.position.y, person.position.y];
  assert.ok(Math.max(...ys) - Math.min(...ys) > 40);

  setLocale("en");
  const en = buildLineageElements(nodes, edges, t, (label) => translateRelationType(label, "en"));
  assert.equal(en.nodes.find((node) => node.id === "doc")?.data.label, "Source doc\n(Entity)");
  assert.equal(en.edges[0]?.label, "wasDerivedFrom");
});

test("parallel lineage relations fan out as separate undirected curves", () => {
  setLocale("zh");
  const graph = buildLineageElements(
    [
      { id: "a", label: "A", prov_type: "Entity", parent_id: "group_entity" },
      { id: "b", label: "B", prov_type: "Entity", parent_id: "group_entity" },
    ],
    [
      { id: "domain", source: "a", target: "b", label: "rdfs:domain" },
      { id: "range", source: "b", target: "a", label: "rdfs:range" },
      { id: "domain-back", source: "b", target: "a", label: "rdfs:domain" },
    ],
    t,
    (label) => translateRelationType(label, "zh"),
  );

  assert.equal(graph.edges.length, 2);
  assert.deepEqual(graph.edges.map((edge) => edge.label).sort(), ["值域", "定义域"]);
  assert.notEqual(graph.edges[0]?.data.curve, graph.edges[1]?.data.curve);
  assert.ok(graph.edges.every((edge) => edge.data.curve !== 0));
  setLocale("en");
});

test("every undirected lineage link is a cubic bezier, including a single relation", () => {
  const single = undirectedEdgeGeometry(0, 0, 240, 0, 0);
  const opposite = undirectedEdgeGeometry(0, 0, 240, 0, -46);
  assert.match(single.path, /^M0,0 C/);
  assert.equal(single.path.includes(" L"), false);
  assert.equal(single.labelX, 120);
  assert.ok(single.labelY > 20);
  assert.ok(opposite.labelY < -20);
  assert.notEqual(single.labelY, opposite.labelY);
});
