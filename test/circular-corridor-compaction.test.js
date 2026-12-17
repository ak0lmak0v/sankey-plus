const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const dataUrl = source => 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
const read = file => fs.readFileSync(path.join(__dirname, '../src', file), 'utf8');
const moduleSource = read('circularCorridorCompaction.js')
  .replace("'./rightTurnCompaction.js'", JSON.stringify(dataUrl(read('rightTurnCompaction.js'))));
const helper = import(dataUrl(moduleSource));

function draw(link) {
  const c = link.circularPathData;
  const bottom = link.circularLinkType === 'bottom';
  const sign = bottom ? 1 : -1, sweep = bottom ? 1 : 0;
  const departure = c.rightDepartureInnerExtent ?? c.rightInnerExtent;
  const sourceRadius = c.rightSourceLargeArcRadius ?? c.rightLargeArcRadius;
  return `M${c.sourceX} ${c.sourceY}L${departure} ${c.sourceY}` +
    `A${sourceRadius} ${c.rightSmallArcRadius} 0 0 ${sweep} ${c.rightFullExtent} ${c.sourceY + sign * c.rightSmallArcRadius}` +
    `L${c.rightFullExtent} ${c.verticalRightInnerExtent}` +
    `A${c.rightLargeArcRadius} ${c.rightLargeArcRadius} 0 0 ${sweep} ${c.rightInnerExtent} ${c.verticalFullExtent}` +
    `L${c.leftInnerExtent} ${c.verticalFullExtent}` +
    `A${c.leftLargeArcRadius} ${c.leftLargeArcRadius} 0 0 ${sweep} ${c.leftFullExtent} ${c.verticalLeftInnerExtent}` +
    `L${c.leftFullExtent} ${c.targetY + sign * c.leftSmallArcRadius}` +
    `A${c.leftLargeArcRadius} ${c.leftSmallArcRadius} 0 0 ${sweep} ${c.leftInnerExtent} ${c.targetY}` +
    `L${c.targetX} ${c.targetY}`;
}

function returnLink({side = 'top', sx, sy, tx, ty, right, left, shelf, radius = 10}) {
  const sign = side === 'bottom' ? 1 : -1;
  const link = {source: {column: 2}, target: {column: 1}, width: 4,
    circular: true, circularLinkType: side,
    circularPathData: {sourceX: sx, sourceY: sy, targetX: tx, targetY: ty,
      rightFullExtent: right, rightInnerExtent: right - radius, leftFullExtent: left,
      leftInnerExtent: left + radius, rightSmallArcRadius: radius, rightLargeArcRadius: radius,
      leftSmallArcRadius: radius, leftLargeArcRadius: radius, verticalFullExtent: shelf,
      verticalRightInnerExtent: shelf - sign * radius, verticalLeftInnerExtent: shelf - sign * radius}};
  link.path = draw(link);
  return link;
}

test('adjacent top shelves with different targets close unused space without moving the ports', async () => {
  const {compactCircularCorridorGaps} = await helper;
  const outer = returnLink({sx: 200, sy: 100, tx: 100, ty: 130, right: 220, left: 80, shelf: 20});
  const inner = returnLink({sx: 160, sy: 75, tx: 120, ty: 90, right: 180, left: 105, shelf: 38});
  compactCircularCorridorGaps({links: [outer, inner], nodes: []}, 1, draw);
  assert.equal(inner.circularPathData.verticalFullExtent - outer.circularPathData.verticalFullExtent, 5);
  assert.equal(inner.circularPathData.sourceY, 75);
  assert.equal(inner.circularPathData.targetY, 90);
  assert.equal(inner.circularPathData.verticalRightInnerExtent, inner.circularPathData.verticalFullExtent + 10);
});

test('bottom right legs close a gap between targets while retaining an already packed pair', async () => {
  const {compactCircularCorridorGaps} = await helper;
  const inner = returnLink({side: 'bottom', sx: 180, sy: 110, tx: 115, ty: 115, right: 205, left: 100, shelf: 235});
  const middle = returnLink({side: 'bottom', sx: 180, sy: 105, tx: 115, ty: 110, right: 210, left: 95, shelf: 240});
  const outer = returnLink({side: 'bottom', sx: 180, sy: 80, tx: 115, ty: 90, right: 240, left: 70, shelf: 260});
  compactCircularCorridorGaps({links: [inner, middle, outer], nodes: []}, 1, draw);
  assert.equal(middle.circularPathData.rightFullExtent - inner.circularPathData.rightFullExtent, 5);
  assert.equal(outer.circularPathData.rightFullExtent - middle.circularPathData.rightFullExtent, 5);
  assert.equal(inner.circularPathData.verticalFullExtent, 235);
});

test('left legs can reclaim empty space where upper and lower turns share a column', async () => {
  const {compactCircularCorridorGaps} = await helper;
  const upper = returnLink({sx: 220, sy: 100, tx: 140, ty: 240, right: 250, left: 80, shelf: 30});
  const lower = returnLink({side: 'bottom', sx: 160, sy: 95, tx: 140, ty: 70,
    right: 200, left: 105, shelf: 200});
  compactCircularCorridorGaps({links: [upper, lower], nodes: []}, 1, draw);
  assert.equal(lower.circularPathData.leftFullExtent - upper.circularPathData.leftFullExtent, 5);
  assert.equal(upper.circularPathData.verticalFullExtent, 30);
  assert.equal(lower.circularPathData.verticalFullExtent, 200);
  assert.equal(upper.circularPathData.targetY, 240);
  assert.equal(lower.circularPathData.targetY, 70);
});

test('neighboring lower shelves reclaim empty space between separate return groups', async () => {
  const {compactCircularCorridorGaps} = await helper;
  const inner = returnLink({side: 'bottom', sx: 160, sy: 95, tx: 140, ty: 90,
    right: 190, left: 105, shelf: 150});
  const outer = returnLink({side: 'bottom', sx: 160, sy: 75, tx: 140, ty: 70,
    right: 210, left: 80, shelf: 175});
  compactCircularCorridorGaps({links: [inner, outer], nodes: []}, 1, draw);
  assert.equal(outer.circularPathData.verticalFullExtent - inner.circularPathData.verticalFullExtent, 5);
  assert.equal(inner.circularPathData.targetY, 90);
  assert.equal(outer.circularPathData.targetY, 70);
});

test('nested top returns follow both legs even with an unrelated shelf at the same height', async () => {
  const {compactCircularCorridorGaps} = await helper;
  const inner = returnLink({sx: 160, sy: 100, tx: 80, ty: 90, right: 180, left: 60, shelf: 20});
  const outer = returnLink({sx: 210, sy: 130, tx: 80, ty: 95, right: 230, left: 55, shelf: 25});
  outer.target = inner.target;
  const remote = returnLink({sx: 450, sy: 100, tx: 380, ty: 90, right: 470, left: 360, shelf: 22});
  remote.target.column = 4;
  const original = remote.path;
  compactCircularCorridorGaps({links: [inner, remote, outer], nodes: []}, 1, draw);
  assert.equal(outer.circularPathData.verticalFullExtent, 20);
  assert.equal(inner.circularPathData.verticalFullExtent, 25);
  assert.equal(remote.path, original);
  assert.equal(inner.path, draw(inner));
});

test('enclosing shelves reclaim space as a unit without crossing a rendered flow', async () => {
  const {lowerNestedRuns} = await helper;
  const a = returnLink({sx: 200, sy: 150, tx: 80, ty: 140, right: 230, left: 55, shelf: 25, radius: 15});
  const b = returnLink({sx: 240, sy: 160, tx: 80, ty: 145, right: 265, left: 50, shelf: 20});
  const local = returnLink({sx: 200, sy: 145, tx: 170, ty: 130, right: 225, left: 150, shelf: 100});
  a.circularPathData.rightShelfInnerExtent = a.circularPathData.rightInnerExtent;
  local.source = a.source;
  b.target = a.target;
  const flow = {path: 'M100 80 L210 80', width: 6};
  lowerNestedRuns({links: [a, b, local, flow], nodes: []}, 1, draw);
  const y = a.circularPathData.verticalFullExtent;
  assert.ok(y > 74 && y <= 75.1, String(y));
  assert.equal(y - b.circularPathData.verticalFullExtent, 5);
  assert.equal(local.circularPathData.verticalFullExtent, 100);
});

test('reciprocal local returns use available height for the departure bend', async () => {
  const {lowerNestedRuns} = await helper;
  const down = returnLink({sx: 120, sy: 110, tx: 100, ty: 205, right: 165, left: 60, shelf: 20, radius: 35});
  const up = returnLink({sx: 120, sy: 205, tx: 100, ty: 110, right: 180, left: 85, shelf: 40});
  down.target.column = down.source.column;
  up.target = down.source;
  up.source = down.target;
  down.circularPathData.rightSmallArcRadius = 6;
  down.path = draw(down);
  lowerNestedRuns({links: [down, up], nodes: []}, 1, draw);
  assert.equal(down.circularPathData.rightSmallArcRadius, 35);
  assert.equal(down.path, draw(down));
});

test('overlapping upper returns with different destinations descend together', async () => {
  const {lowerNestedRuns} = await helper;
  const a = returnLink({sx: 200, sy: 210, tx: 80, ty: 180, right: 230, left: 55, shelf: 25});
  const b = returnLink({sx: 270, sy: 200, tx: 140, ty: 190, right: 290, left: 118, shelf: 20});
  lowerNestedRuns({links: [a, b], nodes: []}, 1, draw);
  const y = a.circularPathData.verticalFullExtent;
  assert.ok(y > 145 && y <= 160);
  assert.equal(y - b.circularPathData.verticalFullExtent, 5);
});

test('a staggered departure cannot turn back along a short upper shelf', async () => {
  const {fitShortTopShelves} = await helper;
  const link = returnLink({sx: 100, sy: 220, tx: 140, ty: 150, right: 165, left: 120, shelf: 40});
  const c = link.circularPathData;
  c.rightInnerExtent = 105;
  c.rightLargeArcRadius = c.rightSmallArcRadius = 60;
  c.verticalRightInnerExtent = 100;
  link.source.column = link.target.column;
  link.path = draw(link);
  fitShortTopShelves({links: [link], nodes: []}, draw);
  const fixed = link.circularPathData;
  assert.ok(fixed.rightInnerExtent >= fixed.leftInnerExtent);
  assert.equal(fixed.rightLargeArcRadius, 35);
  assert.equal(fixed.rightDepartureInnerExtent, 105);
  assert.equal(fixed.rightSourceLargeArcRadius, 60);
  assert.equal(link.path, draw(link));
});

test('a thick top self-loop fits inside the return to its own node', async () => {
  const {lowerNestedRuns} = await helper;
  const loop = returnLink({sx: 120, sy: 160, tx: 100, ty: 160, right: 140, left: 80, shelf: 20, radius: 15});
  loop.width = 20;
  loop.source = loop.target;
  const outer = returnLink({sx: 220, sy: 180, tx: 100, ty: 172, right: 250, left: 67, shelf: 100, radius: 28});
  outer.target = loop.target;
  lowerNestedRuns({links: [loop, outer], nodes: []}, 1, draw);
  assert.equal(outer.circularPathData.verticalFullExtent, 100);
  assert.equal(loop.circularPathData.verticalFullExtent, 113);
  assert.equal(loop.circularPathData.verticalLeftInnerExtent, 128);
  assert.equal(loop.path, draw(loop));
});

test('a chain of adjacent returns can descend past a neighbor wrapping a self-loop', async () => {
  const {lowerNestedRuns} = await helper;
  const nodes = [0,1,2,3].map(column => ({column}));
  const loop = returnLink({sx: 90, sy: 55, tx: 70, ty: 55, right: 105, left: 55, shelf: 35});
  const fixed = returnLink({sx: 170, sy: 180, tx: 70, ty: 60, right: 185, left: 50, shelf: 30, radius: 15});
  const a = returnLink({sx: 250, sy: 180, tx: 150, ty: 180, right: 270, left: 130, shelf: 35});
  const b = returnLink({sx: 330, sy: 180, tx: 230, ty: 180, right: 350, left: 210, shelf: 40});
  const links = [loop, fixed, a, b];
  links.forEach((l,i) => { l.source = nodes[i]; l.target = nodes[Math.max(0,i-1)]; });
  lowerNestedRuns({links, nodes: []}, 1, draw);
  assert.equal(loop.circularPathData.verticalFullExtent, 35);
  assert.equal(fixed.circularPathData.verticalFullExtent, 30);
  assert.ok(a.circularPathData.verticalFullExtent > 150);
  assert.equal(b.circularPathData.verticalFullExtent - a.circularPathData.verticalFullExtent, 5);
});

test('final packing lowers the inner bottom group when the outer bend has no room', async () => {
  const {lowerNestedRuns} = await helper;
  const inner = returnLink({side: 'bottom', sx: 160, sy: 90, tx: 100, ty: 110, right: 180, left: 80, shelf: 150});
  const middle = returnLink({side: 'bottom', sx: 200, sy: 90, tx: 100, ty: 105, right: 220, left: 75, shelf: 155});
  const outer = returnLink({side: 'bottom', sx: 240, sy: 140.5, tx: 100, ty: 100, right: 260, left: 70, shelf: 161.5});
  inner.target = middle.target = outer.target;
  const links = [inner, middle, outer];
  lowerNestedRuns({links, nodes: []}, 1, draw);
  assert.deepEqual(links.map(l => l.circularPathData.verticalFullExtent), [151.5, 156.5, 161.5]);
  for (const link of links) assert.equal(link.path, draw(link));
});

test('final self-loop packing releases excess height without changing ports or turns', async () => {
  const {compactRenderedLoops} = await helper;
  const loop = returnLink({sx: 120, sy: 180, tx: 100, ty: 180, right: 135, left: 85, shelf: 20});
  loop.source = loop.target = {y0: 178, y1: 200};
  compactRenderedLoops({links: [loop], nodes: [loop.source]}, 1, draw);
  const c = loop.circularPathData;
  assert.equal(c.verticalFullExtent, 152);
  assert.equal(c.verticalLeftInnerExtent, 162);
  assert.equal(c.verticalRightInnerExtent, 162);
  assert.equal(c.sourceY, 180);
  assert.equal(loop.path, draw(loop));
});

test('a self-loop already nested against its outer shelf stays packed', async () => {
  const {compactRenderedLoops} = await helper;
  const loop = returnLink({sx: 120, sy: 180, tx: 100, ty: 180, right: 135, left: 85, shelf: 70});
  const outer = returnLink({sx: 220, sy: 210, tx: 100, ty: 185, right: 240, left: 80, shelf: 65});
  loop.source = loop.target = outer.target;
  const path = loop.path;
  compactRenderedLoops({links: [loop, outer], nodes: []}, 1, draw);
  assert.equal(loop.path, path);
});

test('a small reduction does not split a packed loop with a known title position', async () => {
  const {compactRenderedLoops} = await helper;
  const loop = returnLink({sx: 120, sy: 180, tx: 100, ty: 180, right: 135, left: 85, shelf: 120});
  const outer = returnLink({sx: 220, sy: 210, tx: 100, ty: 185, right: 240, left: 80, shelf: 115});
  loop.source = loop.target = outer.target = {y0: 178, y1: 200};
  const path = loop.path;
  compactRenderedLoops({links: [loop, outer], nodes: []}, 1, draw);
  assert.equal(loop.path, path);
});

test('a top loop can sit inside a through-route that used to cross both legs', async () => {
  const {compactRenderedLoops} = await helper;
  const loop = returnLink({sx: 120, sy: 180, tx: 100, ty: 180, right: 135, left: 85, shelf: 20});
  loop.source = loop.target;
  const across = returnLink({sx: 220, sy: 210, tx: 60, ty: 210, right: 240, left: 40, shelf: 90});
  compactRenderedLoops({links: [loop, across], nodes: []}, 1, draw);
  assert.equal(loop.circularPathData.verticalFullExtent, 152);
  assert.equal(across.circularPathData.verticalFullExtent, 90);
});

test('a stretched lower self-loop reclaims its original symmetric turns', async () => {
  const {compactRenderedLoops} = await helper;
  const loop = returnLink({side: 'bottom', sx: 120, sy: 100, tx: 100, ty: 100, right: 135, left: 65, shelf: 161});
  loop.source = loop.target;
  const c = loop.circularPathData;
  c.leftLargeArcRadius = c.leftSmallArcRadius = 30;
  c.leftInnerExtent = 95;
  c.verticalLeftInnerExtent = 131;
  loop.path = draw(loop);
  compactRenderedLoops({links: [loop], nodes: []}, 1, draw);
  assert.equal(loop.circularPathData.leftLargeArcRadius, 10);
  assert.equal(loop.circularPathData.verticalFullExtent, 121);
  assert.equal(loop.path, draw(loop));
});

test('interleaved upper returns cross once without running along the same shelf', async () => {
  const {compactRenderedLoops} = await helper;
  const inner = returnLink({sx: 160, sy: 100, tx: 50, ty: 90, right: 180, left: 30, shelf: 30});
  const outer = returnLink({sx: 160, sy: 160, tx: 50, ty: 95, right: 190, left: 25, shelf: 25});
  outer.target = inner.target;
  const through = returnLink({sx: 280, sy: 120, tx: 145, ty: 180, right: 300, left: 125, shelf: 31});
  through.target.column = 2;
  through.source.column = 3;
  const graph = {nodes: [], links: [outer, through, inner]};
  compactRenderedLoops(graph, 1, draw);
  assert.deepEqual(graph.links.map(l => l.circularPathData.verticalFullExtent), [21, 31, 26]);
  const paths = graph.links.map(l => l.path);
  compactRenderedLoops(graph, 1, draw);
  assert.deepEqual(graph.links.map(l => l.path), paths);
});

test('packed arrivals leave room for a label above the target', async () => {
  const {compactRenderedLoops} = await helper;
  const a = returnLink({sx: 160, sy: 110, tx: 50, ty: 110, right: 180, left: 30, shelf: 82});
  const b = returnLink({sx: 200, sy: 130, tx: 50, ty: 116, right: 220, left: 25, shelf: 77});
  a.target.y0 = 95;
  b.target = a.target;
  compactRenderedLoops({nodes: [], links: [a,b]}, 1, draw);
  assert.deepEqual([a,b].map(l => l.circularPathData.verticalFullExtent), [73,68]);
});

test('enclosing return descends after the last short branch', async () => {
  const {compactRenderedLoops} = await helper;
  const fn = read('circularPath.js').split('function createCircularPathString(link) {')[1].split('\n}')[0];
  const render = Function('link', fn);
  const a = returnLink({sx: 160, sy: 100, tx: 50, ty: 90, right: 180, left: 30, shelf: 50});
  const b = returnLink({sx: 500, sy: 110, tx: 50, ty: 100, right: 530, left: 20, shelf: 45});
  b.target = a.target;
  const across = returnLink({sx: 500, sy: 90, tx: 145, ty: 180, right: 515, left: 125, shelf: 51});
  across.target.column = 2;
  across.source.column = b.source.column = 3;
  const links = [a,b,across];
  for (const link of links) link.path = render(link);
  compactRenderedLoops({nodes: [],links}, 1, render);
  assert.equal(b.circularPathData.verticalFullExtent, 46);
  assert.match(b.path, /C/);
  assert.equal(b.path, render(b));
});

test('packed returns reclaim height released by a shortened self-loop', async () => {
  const {compactRenderedLoops} = await helper;
  const loop = returnLink({sx: 110, sy: 180, tx: 90, ty: 180, right: 130, left: 70, shelf: 50});
  loop.target = loop.source;
  const a = returnLink({sx: 200, sy: 180, tx: 50, ty: 180, right: 220, left: 30, shelf: 45});
  const b = returnLink({sx: 260, sy: 195, tx: 40, ty: 195, right: 280, left: 20, shelf: 40});
  compactRenderedLoops({nodes: [], links: [loop,a,b]}, 1, draw, true);
  assert.ok(a.circularPathData.verticalFullExtent > 140);
  assert.equal(a.circularPathData.verticalFullExtent - b.circularPathData.verticalFullExtent, 5);
});

for (const side of ['top', 'bottom']) {
  test(side + ' local return stays inside the longer return from the same port group', async () => {
    const {compactRenderedLoops} = await helper;
    const sign = side === 'top' ? -1 : 1;
    const inner = returnLink({side, sx: 100, sy: 100, tx: 85, ty: 100, right: 120, left: 70, shelf: 100 + sign * 25});
    const outer = returnLink({side, sx: 100, sy: 100 - sign * 5, tx: 35, ty: 110, right: 115, left: 20, shelf: 100 + sign * 30});
    inner.target.column = inner.source.column;
    outer.source = inner.source;
    const links = [outer,inner];
    compactRenderedLoops({nodes: [],links}, 1, draw);
    const a = inner.circularPathData, b = outer.circularPathData;
    assert.equal(b.rightFullExtent - a.rightFullExtent, 5);
    assert.equal(b.verticalRightInnerExtent, a.verticalRightInnerExtent);
    assert.equal(b.rightLargeArcRadius, a.rightLargeArcRadius + 5);
    assert.deepEqual(links.map(l => l.path), links.map(draw));
  });
}

test('a local top shelf moves inside its enclosing return with the adjacent bundle', async () => {
  const {compactRenderedLoops} = await helper;
  const local = returnLink({sx: 150, sy: 180, tx: 135, ty: 150, right: 170, left: 115, shelf: 40});
  const outer = returnLink({sx: 150, sy: 185, tx: 40, ty: 150, right: 200, left: 20, shelf: 100});
  const neighbor = returnLink({sx: 250, sy: 130, tx: 135, ty: 155, right: 270, left: 110, shelf: 35});
  local.target.column = local.source.column;
  outer.source = local.source;
  neighbor.target = local.target;
  neighbor.source.column = 3;
  const links = [local,outer,neighbor];
  compactRenderedLoops({nodes: [],links}, 1, draw);
  assert.deepEqual(links.map(l => l.circularPathData.verticalFullExtent), [100,95,90]);
});

test('packed lower turns shrink together around an upward return in the same column', async () => {
  const {compactRenderedLoops} = await helper;
  const local = returnLink({sx: 155, sy: 100, tx: 140, ty: 230, right: 180, left: 115, shelf: 40, radius: 20});
  const a = returnLink({side:'bottom', sx: 260, sy: 125, tx: 140, ty: 130,
    right: 320, left: 95, shelf: 260, radius: 40});
  const b = returnLink({side:'bottom', sx: 350, sy: 120, tx: 140, ty: 125,
    right: 410, left: 90, shelf: 265, radius: 45});
  local.source = a.target;
  b.target = a.target;
  compactRenderedLoops({nodes: [], links: [local,a,b]}, 1, draw);
  assert.deepEqual([a,b].map(l => l.circularPathData.leftLargeArcRadius), [25,30]);
  assert.deepEqual([a,b].map(l => l.circularPathData.verticalFullExtent), [260,265]);
  assert.deepEqual([a,b].map(l => l.circularPathData.leftInnerExtent), [135,135]);
  assert.equal(local.circularPathData.leftFullExtent, 115);
});

test('packed departures reserve space above the source across different targets', async () => {
  const {compactRenderedLoops} = await helper;
  const a = returnLink({sx: 160, sy: 110, tx: 80, ty: 120, right: 180, left: 60, shelf: 89});
  const b = returnLink({sx: 200, sy: 130, tx: 50, ty: 130, right: 220, left: 30, shelf: 84});
  a.source.y0 = 103;
  compactRenderedLoops({nodes: [], links: [a,b]}, 1, draw);
  assert.deepEqual([a,b].map(l => l.circularPathData.verticalFullExtent), [81,76]);
});

test('a remote enclosing shelf does not stretch a self-loop above its label', async () => {
  const {compactRenderedLoops} = await helper;
  const loop = returnLink({sx: 120, sy: 180, tx: 100, ty: 180, right: 135, left: 85, shelf: 40});
  const outer = returnLink({sx: 220, sy: 210, tx: 100, ty: 185, right: 240, left: 80, shelf: 35});
  loop.source = loop.target = outer.target = {y0: 178, y1: 200};
  const fixed = outer.path;
  compactRenderedLoops({links: [loop, outer], nodes: [loop.source]}, 1, draw);
  assert.equal(loop.circularPathData.verticalFullExtent, 128);
  assert.equal(outer.path, fixed);
});

const renderPath = Function('link', read('circularPath.js')
  .split('function createCircularPathString(link) {')[1].split('\n}')[0]);

for (const ordered of [false,true]) {
  test('isolated port bends have independent shelf radii, ordering=' + ordered, async () => {
    const {bridgeReciprocalReturns} = await helper;
    const link = returnLink({sx:240,tx:60,sy:200,ty:230,left:15,right:285,shelf:20,radius:40});
    const graph = {links:[link],nodes:[]};
    bridgeReciprocalReturns(graph,1,5,renderPath,ordered);
    const c = link.circularPathData;
    assert.deepEqual([c.leftSmallArcRadius,c.rightSmallArcRadius],[7,7]);
    assert.deepEqual([c.leftShelfArcRadius,c.rightLargeArcRadius],[40,40]);
    assert.deepEqual([c.leftFullExtent,c.rightFullExtent,c.verticalFullExtent],[15,285,20]);
    assert.match(link.path,/L278 200 A7 7/);
    assert.match(link.path,/L55 20 A40 40/);
    assert.equal(link.path,renderPath(link));
  });

  test('neighbouring turns retain their concentric radii, ordering=' + ordered, async () => {
    const {bridgeReciprocalReturns} = await helper;
    const inner = returnLink({sx:240,tx:60,sy:200,ty:230,left:15,right:285,shelf:20,radius:40});
    const outer = returnLink({sx:240,tx:60,sy:195,ty:225,left:10,right:290,shelf:15,radius:45});
    const links = [inner,outer], before = links.map(l => l.path);
    bridgeReciprocalReturns({links,nodes:[]},1,5,renderPath,ordered);
    assert.deepEqual(links.map(l => l.path),before);
  });

  test('a local upper run descends together with clearance for labels, ordering=' + ordered, async () => {
    const {bridgeReciprocalReturns} = await helper;
    const a = returnLink({sx:240,tx:220,sy:200,ty:310,left:205,right:255,shelf:40});
    const b = returnLink({sx:240,tx:60,sy:205,ty:260,left:45,right:260,shelf:35});
    a.target.column = a.source.column;
    for (const l of [a,b]) {
      l.source.y0 = 190;
      l.target.y0 = 240;
    }
    bridgeReciprocalReturns({links:[a,b],nodes:[]},1,5,renderPath,ordered);
    assert.ok(a.circularPathData.verticalFullExtent > 140);
    assert.ok(a.circularPathData.verticalFullExtent <= 168);
    assert.equal(a.circularPathData.verticalFullExtent-b.circularPathData.verticalFullExtent,5);
  });
}

for (const ordered of [false,true]) {
  test(`wide inter-column departures recover circular bends when space permits (ordered=${ordered})`, async () => {
    const {bridgeReciprocalReturns} = await helper;
    for (const shelf of [20,85]) {
      const link = returnLink({sx:150,sy:130,tx:60,ty:170,right:185,left:25,shelf,radius:30});
      const c = link.circularPathData;
      link.source.y0 = 110; link.target.y0 = 150;
      link.width = 12;
      c.rightSmallArcRadius = 13;
      link.path = renderPath(link);
      bridgeReciprocalReturns({nodes:[],links:[link]},1,5,renderPath,ordered);
      assert.equal(link.circularPathData.rightSmallArcRadius,shelf===20 ? 30 : 13);
      assert.equal(link.circularPathData.rightFullExtent,185);
      assert.equal(link.path,renderPath(link));
    }
  });
}

test('explicit upper return clears the target loop and avoids a distant crossing', async () => {
  const {bridgeReciprocalReturns} = await helper;
  const link = returnLink({sx:110,sy:245,tx:90,ty:140,right:150,left:50,shelf:20});
  Object.assign(link.source,{column:1,y0:220,y1:250});
  Object.assign(link.target,{column:1,y0:125,y1:160});
  link._forceCircularLinkType = 'top';
  const loop = returnLink({sx:110,sy:130,tx:90,ty:130,right:125,left:75,shelf:95});
  loop.source = loop.target = link.target;
  const obstacle = returnLink({sx:180,sy:66,tx:120,ty:66,right:195,left:105,shelf:5});
  const graph = {links:[link,loop,obstacle],nodes:[link.source,link.target]};
  bridgeReciprocalReturns(graph,1,5,renderPath);
  assert.equal(link.circularPathData.verticalFullExtent,90);
  assert.equal(link.path,renderPath(link));
});

for (const ordered of [false,true]) {
  test(`local shelf cannot split a packed return bundle (ordered=${ordered})`, async () => {
    const {bridgeReciprocalReturns} = await helper;
    const target = {column:0,y0:110,y1:145};
    const links = [
      returnLink({sx:210,sy:150,tx:60,ty:115,right:275,left:30,shelf:40}),
      returnLink({sx:210,sy:180,tx:190,ty:85,right:230,left:165,shelf:45}),
      returnLink({sx:210,sy:120,tx:60,ty:120,right:255,left:35,shelf:50}),
      returnLink({sx:210,sy:90,tx:60,ty:125,right:245,left:40,shelf:55})
    ];
    for (const [i,l] of links.entries()) {
      l.path = renderPath(l);
      l.source.y0 = l.circularPathData.sourceY-5;
      if (i===1) l.target = {column:2,y0:80,y1:88};
      else l.target = target;
    }
    bridgeReciprocalReturns({nodes:[],links},1,5,renderPath,ordered);
    const shelves = links.map(l=>l.circularPathData.verticalFullExtent);
    assert.deepEqual(shelves,[40,55,45,50]);
    for (const l of links) assert.equal(l.path,renderPath(l));
  });
}

test('a descending return can move inside the opposite bundle without moving the ports', async () => {
  const {bridgeReciprocalReturns} = await helper;
  const upper = {column:2,y0:100,y1:130}, lower = {column:2,y0:240,y1:280};
  const down = returnLink({side:'bottom',sx:110,sy:120,tx:90,ty:275,right:160,left:75,shelf:300,radius:40});
  const up = returnLink({sx:110,sy:250,tx:90,ty:105,right:140,left:65,shelf:60,radius:20});
  const outer = returnLink({sx:110,sy:260,tx:30,ty:180,right:155,left:10,shelf:40,radius:15});
  Object.assign(down,{source:upper,target:lower});
  Object.assign(up,{source:lower,target:upper});
  outer.source=lower;
  const c=down.circularPathData;
  Object.assign(c,{leftSmallArcRadius:8,leftLargeArcRadius:8,leftInnerExtent:83,verticalLeftInnerExtent:292});
  down.path=renderPath(down);
  bridgeReciprocalReturns({nodes:[upper,lower],links:[down,up,outer]},1,5,renderPath);
  assert.equal(down.circularPathData.rightFullExtent,135);
  assert.equal(down.circularPathData.rightLargeArcRadius,15);
  assert.match(down.path,/^M110 120 .*L90 275$/);
});

for (const ordered of [false,true]) {
  test(`short target keeps its lower return clear of the title (ordered=${ordered})`, async () => {
    const {bridgeReciprocalReturns} = await helper;
    const upper = {column:1,y0:20,y1:40}, lower = {column:1,y0:70,y1:82};
    const down = returnLink({side:'bottom',sx:110,tx:90,sy:38,ty:80,right:145,left:65,shelf:110});
    const up = returnLink({side:'bottom',sx:110,tx:90,sy:80,ty:35,right:138,left:58,shelf:117});
    Object.assign(down,{source:upper,target:lower});
    down.path=renderPath(down); up.path=renderPath(up);
    Object.assign(up,{source:lower,target:upper});
    bridgeReciprocalReturns({nodes:[upper,lower],links:[down,up]},1,5,renderPath,ordered);
    assert.ok(down.circularPathData.verticalFullExtent-down.width/2 > lower.y1);
    assert.match(down.path,/^M110 38 .*L90 80$/);
  });
}

test('enclosing return closes the lane vacated by an inset departure', async () => {
  const {bridgeReciprocalReturns} = await helper;
  const upper = {column:2,y0:100,y1:130}, lower = {column:2,y0:240,y1:280};
  const down = returnLink({side:'bottom',sx:110,sy:120,tx:90,ty:275,right:160,left:75,shelf:300,radius:40});
  const up = returnLink({sx:110,sy:250,tx:90,ty:105,right:140,left:65,shelf:60,radius:20});
  const outer = returnLink({sx:110,sy:260,tx:30,ty:180,right:155,left:10,shelf:40,radius:20});
  Object.assign(down,{source:upper,target:lower});
  Object.assign(up,{source:lower,target:upper});
  outer.source=lower;
  const enclosing = returnLink({side:'bottom',sx:110,sy:95,tx:90,ty:270,right:165,left:70,shelf:305,radius:45});
  enclosing.target=lower;
  Object.assign(enclosing.circularPathData,{leftSmallArcRadius:13,leftLargeArcRadius:13,leftInnerExtent:83,verticalLeftInnerExtent:292});
  enclosing.path=renderPath(enclosing);
  const c=down.circularPathData;
  Object.assign(c,{leftSmallArcRadius:8,leftLargeArcRadius:8,leftInnerExtent:83,verticalLeftInnerExtent:292});
  down.path=renderPath(down);
  bridgeReciprocalReturns({nodes:[upper,lower],links:[down,up,outer,enclosing]},1,5,renderPath);
  assert.equal(down.circularPathData.rightFullExtent,135);
  assert.equal(down.circularPathData.rightLargeArcRadius,15);
  assert.equal(enclosing.circularPathData.rightFullExtent,160);
  assert.equal(enclosing.circularPathData.rightLargeArcRadius,40);
  assert.equal(enclosing.path,renderPath(enclosing));
  assert.match(down.path,/^M110 120 .*L90 275$/);
});

test('a local return does not split adjacent legs to a common target', async () => {
  const {bridgeReciprocalReturns} = await helper;
  const inner = returnLink({sx:200,sy:110,tx:100,ty:105,right:215,left:80,shelf:25});
  const outer = returnLink({sx:200,sy:175,tx:100,ty:100,right:225,left:75,shelf:20,radius:20});
  const local = returnLink({sx:200,sy:170,tx:185,ty:100,right:220,left:165,shelf:65,radius:15});
  outer.target = inner.target;
  local.source = outer.source;
  local.target = inner.source;
  outer.source.sourceLinks = [outer,local];
  inner.source.sourceLinks = [inner];
  const graph = {nodes:[],links:[inner,outer,local]};
  bridgeReciprocalReturns(graph,1,5,draw);
  assert.equal(outer.circularPathData.rightFullExtent-inner.circularPathData.rightFullExtent,5);
  assert.equal(inner.circularPathData.rightFullExtent-local.circularPathData.rightFullExtent,5);
  for (const link of graph.links) assert.equal(link.path,draw(link));
});

for (const ordered of [false,true]) {
  test('reciprocal legs follow the next available lane after a turn, ordering='+ordered, async () => {
    const {bridgeReciprocalReturns} = await helper;
    const inner = returnLink({sx:200,sy:210,tx:100,ty:105,right:220,left:80,shelf:25,radius:15});
    const outer = returnLink({sx:200,sy:335,tx:100,ty:100,right:230,left:75,shelf:20,radius:25});
    const local = returnLink({sx:200,sy:330,tx:185,ty:200,right:225,left:165,shelf:130,radius:20});
    const reverse = returnLink({sx:200,sy:205,tx:185,ty:330,right:215,left:140,shelf:55,radius:10});
    outer.target = inner.target;
    local.source = reverse.target = outer.source;
    local.target = reverse.source = inner.source;
    outer.source.sourceLinks = [outer,local];
    inner.source.sourceLinks = [inner,reverse];
    const graph = {nodes:[],links:[inner,outer,local,reverse]};
    for (const link of graph.links) link.path = renderPath(link);
    bridgeReciprocalReturns(graph,1,5,renderPath,ordered);
    for (const [link,neighbour,atSource] of [[local,outer,true],[reverse,inner,false]]) {
      const c = link.circularPathData;
      assert.ok(c.rightTransition);
      const x = atSource ? c.rightTransition.x : c.rightFullExtent;
      assert.equal(neighbour.circularPathData.rightFullExtent-x,5);
      assert.match(link.path,/C/);
      assert.equal(link.path,renderPath(link));
    }
  });
}

for (const ordered of [false,true]) {
  test('a middle column does not split a shared arrival bundle, ordering='+ordered, async () => {
    const {bridgeReciprocalReturns} = await helper;
    const outer = returnLink({sx:300,sy:150,tx:60,ty:140,right:330,left:25,shelf:20});
    const short = returnLink({sx:300,sy:145,tx:170,ty:120,right:325,left:150,shelf:25});
    const middle = returnLink({sx:185,sy:115,tx:60,ty:145,right:210,left:30,shelf:30});
    short.source = outer.source = {column:3,y0:130};
    middle.source = short.target = {column:2,y0:100};
    middle.target = outer.target = {column:1,y0:120};
    const graph = {nodes:[],links:[short,outer,middle]};
    for (const link of graph.links) link.path = renderPath(link);
    bridgeReciprocalReturns(graph,1,5,renderPath,ordered);
    assert.equal(middle.circularPathData.verticalFullExtent,outer.circularPathData.verticalFullExtent+5);
    assert.equal(short.circularPathData.shelfTransition.y,middle.circularPathData.verticalFullExtent+5);
    assert.equal(short.circularPathData.verticalFullExtent,middle.circularPathData.verticalFullExtent);
    assert.equal(short.path,renderPath(short));
  });
}


for (const ordered of [false,true]) {
  test('opposite isolated turns release excess radius together, ordering='+ordered, async () => {
    const {bridgeReciprocalReturns} = await helper;
    const up = returnLink({sx:240,sy:200,tx:120,ty:170,right:305,left:45,shelf:40,radius:60});
    const down = returnLink({side:'bottom',sx:240,sy:160,tx:120,ty:190,right:310,left:40,shelf:330,radius:65});
    up.circularPathData.rightSmallArcRadius = 30;
    for (const link of [up,down]) {
      const c = link.circularPathData;
      c.leftInnerExtent = 115;
      c.leftFullExtent = 108;
      c.leftSmallArcRadius = c.leftLargeArcRadius = 7;
      c.verticalLeftInnerExtent = c.verticalFullExtent+(link === up ? 7 : -7);
      link.path = renderPath(link);
    }
    const graph = {nodes:[],links:[down,up]};
    bridgeReciprocalReturns(graph,1,5,renderPath,ordered);
    for (const link of graph.links) {
      const c = link.circularPathData;
      assert.ok(c.rightFullExtent-c.sourceX < 40);
      assert.equal(c.rightLargeArcRadius,c.rightSmallArcRadius);
      assert.equal(link.path,renderPath(link));
    }
    assert.equal(down.circularPathData.rightFullExtent-up.circularPathData.rightFullExtent,5);
  });
}

for (const ordered of [false,true]) {
  test('packed shelves keep the same clearance around the right bend, ordering='+ordered, async () => {
    const {bridgeReciprocalReturns} = await helper;
    const outer = returnLink({sx:220,sy:95,tx:90,ty:140,right:255,left:50,shelf:20,radius:30});
    const middle = returnLink({sx:220,sy:90,tx:200,ty:250,right:245,left:160,shelf:25,radius:20});
    const inner = returnLink({sx:220,sy:85,tx:200,ty:175,right:240,left:165,shelf:30,radius:15});
    Object.assign(outer.circularPathData,{rightDepartureInnerExtent:230,rightSourceLargeArcRadius:25,rightSmallArcRadius:20});
    const links = [middle,outer,inner];
    for (const l of links) {
      l.source = outer.source;
      const c = l.circularPathData;
      c.leftLargeArcRadius = c.leftSmallArcRadius = 8;
      c.leftInnerExtent = c.leftFullExtent+8;
      c.verticalLeftInnerExtent = c.verticalFullExtent+8;
      if (l !== outer) l.target.column = l.source.column;
      l.path = renderPath(l);
    }
    bridgeReciprocalReturns({nodes:[],links},1,5,renderPath,ordered);
    const [a,b,c] = [outer,middle,inner].map(l=>l.circularPathData);
    assert.equal(a.rightFullExtent-b.rightFullExtent,5);
    assert.equal(b.rightFullExtent-c.rightFullExtent,5);
    for (const l of [middle,inner]) {
      assert.equal(l.circularPathData.verticalRightInnerExtent,a.verticalRightInnerExtent);
      assert.equal(l.path,renderPath(l));
    }
  });
}

for (const ordered of [false,true]) {
  test('an upper loop releases label space after its neighbour moves away, ordering='+ordered, async () => {
    const {compactRenderedLoops,bridgeReciprocalReturns} = await helper;
    const loop = returnLink({sx:120,sy:180,tx:100,ty:180,right:135,left:85,shelf:120});
    const outer = returnLink({sx:220,sy:210,tx:100,ty:185,right:240,left:80,shelf:115});
    loop.source = loop.target = outer.target = {column:1,y0:178,y1:200};
    const graph = {links:[loop,outer],nodes:[]};
    compactRenderedLoops(graph,1,renderPath);
    assert.equal(loop.circularPathData.verticalFullExtent,120);
    const c = outer.circularPathData;
    c.verticalFullExtent -= 50;
    c.verticalLeftInnerExtent -= 50;
    c.verticalRightInnerExtent -= 50;
    outer.path = renderPath(outer);
    bridgeReciprocalReturns(graph,1,5,renderPath,ordered);
    assert.equal(loop.circularPathData.verticalFullExtent,152);
    assert.equal(loop.path,renderPath(loop));
  });
}

for (const ordered of [false,true]) {
  test('a short return fits under the arrival end of a stepped shelf, ordering='+ordered, async () => {
    const {bridgeReciprocalReturns} = await helper;
    const outgoing = returnLink({sx:220,sy:210,tx:100,ty:140,right:240,left:80,shelf:65});
    const incoming = returnLink({sx:420,sy:195,tx:200,ty:210,right:440,left:180,shelf:120});
    incoming.target = outgoing.source;
    incoming.source.column = 3;
    const c = incoming.circularPathData;
    c.shelfTransition = {start:300,mid:325,end:350,y:70};
    c.verticalLeftInnerExtent = 80;
    const links = [outgoing,incoming];
    for (const l of links) l.path = renderPath(l);
    const original = incoming.path;
    bridgeReciprocalReturns({nodes:[],links},1,5,renderPath,ordered);
    assert.equal(outgoing.circularPathData.verticalFullExtent,75);
    assert.equal(incoming.path,original);
    assert.equal(outgoing.path,renderPath(outgoing));
  });
}

const {parsePath} = require('./helpers/circular-path-geometry.cjs');
for (const distance of [25,70,160]) for (const side of ['bottom','top']) {
  test('reciprocal turns keep an exterior '+side+' shelf across a '+distance+'px gap', async () => {
    const {bridgeReciprocalReturns} = await helper;
    const upper = {column:1,y0:80,y1:100}, lower = {column:1,y0:100+distance,y1:125+distance};
    const shelf = side==='bottom' ? lower.y1+55 : upper.y0-55;
    const down = returnLink({side,sx:110,tx:90,sy:98,ty:lower.y1-10,right:145,left:65,shelf});
    const up = returnLink({side,sx:110,tx:90,sy:lower.y1-5,ty:95,right:138,left:58,
      shelf:shelf+(side==='bottom'?7:-7)});
    Object.assign(down,{source:upper,target:lower});
    Object.assign(up,{source:lower,target:upper});
    const links = [down,up];
    for (const link of links) link.path = renderPath(link);
    bridgeReciprocalReturns({nodes:[upper,lower],links},1,5,renderPath);
    for (const link of links) {
      const path = parsePath(link.path);
      const c = link.circularPathData;
      assert.deepEqual(path[0].nums,[110,c.sourceY]);
      assert.deepEqual(path.at(-1).nums,[90,c.targetY]);
      assert.deepEqual(path.filter(p=>p.cmd==='A').map(p=>p.nums[4]),
        Array(4).fill(side==='bottom'?1:0));
      const y = path[5].nums[1];
      assert.ok(side==='bottom' ? y-link.width/2>=lower.y1 : y+link.width/2<=upper.y0);
      assert.equal(link.path,renderPath(link));
    }
  });
}

test('overlapping stacked returns get separate shelves and vertical legs', async () => {
  const {bridgeReciprocalReturns} = await helper;
  const top = {column:1,y0:20,y1:60}, mid = {column:1,y0:120,y1:150}, low = {column:1,y0:190,y1:220};
  const links = [mid,low].map((target,i) => {
    const link = returnLink({side:'bottom',sx:120,sy:50+i*5,tx:100,ty:target.y1-5,
      right:140,left:80-i*5,shelf:260,radius:7});
    Object.assign(link,{source:top,target});
    link.path = renderPath(link);
    return link;
  });
  bridgeReciprocalReturns({nodes:[top,mid,low],links},1,5,renderPath);
  const [a,b] = links.map(l=>l.circularPathData);
  assert.ok(Math.abs(a.verticalFullExtent-b.verticalFullExtent)>=5);
  assert.ok(Math.abs(a.rightFullExtent-b.rightFullExtent)>=5);
  for (const link of links) assert.equal(link.path,renderPath(link));
});

test('descending return surrounds the target loop without inheriting a distant turn', async () => {
  const {bridgeReciprocalReturns} = await helper;
  const upper = {column:1,y0:20,y1:40}, lower = {column:1,y0:65,y1:135};
  const down = returnLink({side:'bottom',sx:110,tx:90,sy:38,ty:115,right:175,left:35,shelf:240,radius:45});
  const up = returnLink({side:'bottom',sx:110,tx:90,sy:120,ty:35,right:145,left:55,shelf:205});
  const loop = returnLink({side:'bottom',sx:110,tx:90,sy:130,ty:130,right:125,left:75,shelf:155});
  Object.assign(down,{source:upper,target:lower});
  Object.assign(up,{source:lower,target:upper});
  Object.assign(loop,{source:lower,target:lower});
  const links = [down,up,loop];
  for (const link of links) link.path = renderPath(link);
  bridgeReciprocalReturns({nodes:[upper,lower],links},1,5,renderPath);
  const c = down.circularPathData;
  assert.equal(c.verticalFullExtent,160);
  assert.equal(c.rightFullExtent,130);
  assert.equal(c.leftFullExtent,70);
  assert.equal(down.path,renderPath(down));
});

for (const gap of [1,3]) {
  test('reciprocal arrival clears both bends around a loop with a short leg, gap='+gap, async () => {
    const {bridgeReciprocalReturns} = await helper;
    const {samplePath,minDistance} = require('./helpers/circular-path-geometry.cjs');
    const upper = {column:1,y0:20,y1:40}, lower = {column:1,y0:65,y1:135};
    const down = returnLink({side:'bottom',sx:110,tx:90,sy:38,ty:126-gap,right:175,left:35,shelf:240,radius:45});
    const up = returnLink({side:'bottom',sx:110,tx:90,sy:124,ty:35,right:145,left:70,shelf:205,radius:15});
    const loop = returnLink({side:'bottom',sx:110,tx:90,sy:130,ty:130,right:125,left:75,shelf:151});
    Object.assign(down,{source:upper,target:lower});
    Object.assign(up,{source:lower,target:upper});
    Object.assign(loop,{source:lower,target:lower});
    const links = [down,up,loop];
    for (const link of links) link.path = renderPath(link);
    bridgeReciprocalReturns({nodes:[upper,lower],links},gap,5,renderPath);
    // The right departure legitimately crosses the reverse link.
    const arrival = l => samplePath(l.path,160).filter(([x])=>x<=90);
    for (const [inner,outer] of [[loop,down],[down,up]]) {
      const clearance = minDistance(arrival(inner),arrival(outer))-(inner.width+outer.width)/2;
      assert.ok(Math.abs(clearance-gap)<0.05, 'arrival clearance '+clearance);
    }
    assert.equal(up.path,renderPath(up));
  });
}

test('short descending return stays between the source loop and a longer departure', async () => {
  const {bridgeReciprocalReturns} = await helper;
  const upper = {column:2,y0:20,y1:60}, lower = {column:2,y0:125,y1:145};
  const loop = returnLink({side:'bottom',sx:110,tx:90,sy:58,ty:58,right:125,left:75,shelf:79,radius:10});
  const short = returnLink({side:'bottom',sx:110,tx:90,sy:53,ty:140,right:138,left:75,shelf:165,radius:10});
  const long = returnLink({side:'bottom',sx:110,tx:35,sy:48,ty:100,right:133,left:20,shelf:220,radius:10});
  loop.source = loop.target = short.source = long.source = upper;
  short.target = lower;
  const links = [short,loop,long];
  for (const l of links) l.path = renderPath(l);
  bridgeReciprocalReturns({nodes:[],links},1,5,renderPath);
  const [a,b,c] = [loop,short,long].map(l=>l.circularPathData);
  assert.equal(b.rightFullExtent-a.rightFullExtent,5);
  assert.equal(c.rightFullExtent-b.rightFullExtent,5);
  assert.equal(a.sourceY+a.rightSmallArcRadius,b.sourceY+b.rightSmallArcRadius);
  assert.equal(b.sourceY+b.rightSmallArcRadius,c.sourceY+c.rightSmallArcRadius);
  assert.ok(b.verticalFullExtent > lower.y1);
  for (const l of links) assert.equal(l.path,renderPath(l));
});

test('opposite shelf directions share the same right corridor without splitting a packed run', async () => {
  const {bridgeReciprocalReturns} = await helper;
  const rising = returnLink({sx:220,sy:200,tx:60,ty:140,right:235,left:40,shelf:20});
  const down = returnLink({side:'bottom',sx:220,sy:80,tx:100,ty:100,right:250,left:80,shelf:260});
  const outer = returnLink({side:'bottom',sx:220,sy:75,tx:60,ty:155,right:255,left:40,shelf:265,radius:15});
  outer.source = down.source;
  outer.target = rising.target;
  const links = [outer,rising,down];
  for (const l of links) l.path = renderPath(l);
  bridgeReciprocalReturns({nodes:[],links},1,5,renderPath);
  const x = l => l.circularPathData.rightFullExtent;
  assert.equal(x(down)-x(rising),5);
  assert.equal(x(outer)-x(down),5);
  for (const l of links) assert.equal(l.path,renderPath(l));
});
