import test from "node:test";
import assert from "node:assert/strict";

import {
  _linkLabelText,
  _linkLabelAnchorX,
  _linkLabelAnchorY,
  _nodeLabelLines,
  _selfLoopLabelAnchorY,
} from "../src/sankeyPlus.js";

test("node label: split on the first double hyphen into two lines", () => {
  assert.deepEqual(
    _nodeLabelLines("group--child_item--detail"),
    ["group", "child_item--detail"]
  );
  assert.deepEqual(_nodeLabelLines("middle-node"), ["middle-node"]);
});

test("node-hover: if hovered node is target, show value at source end (neighbor)", () => {
  const entry = { name: "entry", index: 1, column: 0 };
  const middle = { name: "middle ○", index: 2, column: 1 };

  const link = { source: entry, target: middle, value: 24 };

  assert.equal(_linkLabelText(link, "source", "node", middle), "24%");
  assert.equal(_linkLabelText(link, "target", "node", middle), "");
  assert.equal(_linkLabelText(link, "self", "node", middle), "");
});

test("node-hover: if hovered node is source, show value at target end (neighbor)", () => {
  const middle = { name: "middle ○", index: 2, column: 1 };
  const exitNode = { name: "exitNode ◐", index: 3, column: 2 };

  const link = { source: middle, target: exitNode, value: 15 };

  assert.equal(_linkLabelText(link, "source", "node", middle), "");
  assert.equal(_linkLabelText(link, "target", "node", middle), "15%");
});

test("node-hover: backlinks also follow neighbor-end rule (ignore direction)", () => {
  const a = { name: "A", index: 10, column: 3 };
  const b = { name: "B", index: 11, column: 1 };

  const backlink = { source: a, target: b, value: 7 };

  // Hovering target => show at source end (neighbor)
  assert.equal(_linkLabelText(backlink, "source", "node", b), "7%");
  assert.equal(_linkLabelText(backlink, "target", "node", b), "");

  // Hovering source => show at target end (neighbor)
  assert.equal(_linkLabelText(backlink, "source", "node", a), "");
  assert.equal(_linkLabelText(backlink, "target", "node", a), "7%");
});

test("node-hover: self-loop label stays inside loop; source/target labels empty", () => {
  const n = { name: "exitNode ○", index: 42, column: 2 };
  const self = { source: n, target: n, value: 10 };

  assert.equal(_linkLabelText(self, "self", "node", n), "10%");
  assert.equal(_linkLabelText(self, "source", "node", n), "");
  assert.equal(_linkLabelText(self, "target", "node", n), "");
});

test("self-loop hover label: if loop is too narrow and overlaps node title band, place % outside above the loop (top)", () => {
  const n = { name: "exitNode ○", index: 42, column: 2, x0: 90, x1: 110, y0: 80, y1: 100 };
  const self = {
    source: n,
    target: n,
    value: 10,
    width: 10,
    circular: true,
    circularLinkType: "top",
    circularPathData: {
      sourceY: 100,
      verticalFullExtent: 60, // top loop extends upward
      leftFullExtent: 96,
      rightFullExtent: 104, // very narrow loop => can't fit inside
    },
  };

  const y = _selfLoopLabelAnchorY(self);
  // Outside above loop => y should be above verticalFullExtent.
  assert.ok(y < self.circularPathData.verticalFullExtent - 1, `Expected y above loop, got ${y}`);
});

test("label X anchor: replaced links fall back to stitched x0/x1 when node coords are missing", () => {
  const link = {
    linkType: "replaced",
    source: { name: "entry" }, // no x1
    target: { name: "middle ◐" },   // no x0
    x0: 40,
    x1: 120,
  };

  assert.equal(_linkLabelAnchorX(link, "source"), 42);
  assert.equal(_linkLabelAnchorX(link, "target"), 118);
});

test("label Y anchor: circular target can be placed above or below the stroke", () => {
  const link = {
    width: 10,
    circular: true,
    circularPathData: { targetY: 100, sourceY: 50 },
  };
  assert.equal(_linkLabelAnchorY(link, "target", "below"), 100 + 5 + 12);
  assert.equal(_linkLabelAnchorY(link, "target", "above"), 100 - 5 - 4);
});



test('outside percentage clears nested upper returns in any input order', () => {
  const n = {name:'A', x0:90, x1:110, y0:80};
  const loop = {source:n, target:n, value:10, width:10, circular:true, circularLinkType:'top',
    circularPathData:{sourceY:100, verticalFullExtent:60, leftFullExtent:96, rightFullExtent:104}};
  n.targetLinks = [39,45].map(y => ({width:4,circularLinkType:'top',circularPathData:{verticalFullExtent:y}}));
  assert.equal(_selfLoopLabelAnchorY(loop),27);
});
