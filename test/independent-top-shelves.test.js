const test = require("node:test");
const assert = require("node:assert/strict");
globalThis.self = globalThis;
const { SankeyChart } = require("../dist/sankeyPlus.js");

function layout(circularSourceOrdering) {
  const nodes = Array.from({ length: 9 }, (_, i) => ({
    name: "n" + i, horizontalSort: i, verticalSort: 0
  }));
  const links = [];
  function add(from, to, value) {
    links.push({ source: nodes[from].name, target: nodes[to].name, value });
  }
  // Two independent families and a self-loop interleave in height order.
  for (let i = 1; i < nodes.length; i++) {
    add(i - 1, i, 40);
    if (i === 1) add(1, 0, 6);
    if (i === 2) add(2, 0, 26);
    if (i === 3) add(3, 3, 18);
    if (i >= 5) add(i, 4, [2, 22, 14, 6][i - 5]);
  }
  const chart = new SankeyChart({
    id: n => n.name, align: "left", width: 2000, height: 1000,
    padding: 25, scale: 0.3, iterations: 10,
    nodes: {
      data: nodes, circularSourceOrdering, width: 15, padding: 25, minPadding: 30,
      virtualPadding: 7, horizontalSort: true, verticalSort: true, setPositions: false
    },
    links: {
      data: links, circularGap: 1, circularLinkPortionTopBottom: 1,
      circularLinkPortionLeftRight: 0.1, useVirtualRoutes: true, baseRadius: 5,
      verticalMargin: 100, horizontalMargin: 60, virtualLinkType: "bezier",
      sortIterations: 12, postSortIterations: 4
    },
    arrows: { enabled: false }
  });
  chart.process();
  return chart.graph.links.filter(l => l.circular && !l.isVirtual && l.circularLinkType === "top");
}

for (const mode of [false, true]) {
  test("independent top shelves stay local and nested shelves stay separated, ordering=" + mode, () => {
    const top = layout(mode);
    const local = top.find(l => l.source.name === "n1").circularPathData;
    const rise = local.sourceY - local.verticalFullExtent;
    assert.ok(rise > 0 && rise < 50, "unexpected local rise " + rise);
    const nested = top.filter(l => l.target.name === "n4")
      .sort((a, b) => a.source.column - b.source.column);
    assert.equal(nested.length, 3);
    for (let i = 1; i < nested.length; i++) {
      const inner = nested[i - 1], outer = nested[i];
      const distance = inner.circularPathData.verticalFullExtent - outer.circularPathData.verticalFullExtent;
      assert.ok(distance >= (inner.width + outer.width) / 2 + 1 - 1e-6);
    }
  });
}
