import { circularMoveGuard, circularChangedSection } from './rightTurnCompaction.js';

const half = link => Math.max(1, link.width || 0) / 2;
const epsilon = 0.2;
const labelClearance = 20;

function ordinaryTurns(link) {
  const c = link.circularPathData;
  return link.circular && !link.isVirtual && c &&
    !c.shelfTransition && !c.sourcePortWrap && !c.mirroredSourceRadius && !c.localPortBridgeRadius &&
    !c.localForwardRadius && !c.localDownwardRadius && !c.leftShelfArcRadius;
}

function regular(link) {
  return link.source !== link.target && ordinaryTurns(link);
}

function intervalsOverlap(a, b) {
  return Math.min(a[1], b[1]) - Math.max(a[0], b[0]);
}

const side = link => link.circularLinkType === 'bottom' ? 1 : -1;

function span(link, axis) {
  const c = link.circularPathData;
  if (axis === 'shelf') return [c.leftShelfInnerExtent ?? c.leftInnerExtent, c.rightShelfInnerExtent ?? c.rightInnerExtent];
  const port = axis === 'left' ? c.targetY : c.sourceY;
  const turn = c[axis + 'SmallArcRadius'];
  const end = c[axis === 'left' ? 'verticalLeftInnerExtent' : 'verticalRightInnerExtent'];
  const start = port + side(link) * turn;
  return [Math.min(start, end), Math.max(start, end)];
}

function change(link, amount, axis, draw, resize = false) {
  const c = {...link.circularPathData}, direction = side(link);
  if (axis === 'shelf') {
    c.verticalFullExtent += amount;
    c.verticalLeftInnerExtent += amount;
    c.verticalRightInnerExtent += amount;
    if (Number.isFinite(c.verticalBuffer)) c.verticalBuffer += direction * amount;
  } else if (axis === 'left') {
    c.leftFullExtent += amount;
    if (resize) {
      c.leftLargeArcRadius -= amount;
      c.leftSmallArcRadius -= amount;
      c.verticalLeftInnerExtent += direction * amount;
      if (Math.min(c.leftLargeArcRadius, c.leftSmallArcRadius) < half(link) + 4) return null;
    } else {
      c.leftInnerExtent += amount;
      if (Number.isFinite(c.leftShelfInnerExtent)) c.leftShelfInnerExtent += amount;
    }
    if (c.leftInnerExtent > c.targetX ||
        (c.leftShelfInnerExtent ?? c.leftInnerExtent) > (c.rightShelfInnerExtent ?? c.rightInnerExtent)) return null;
  } else {
    for (const key of ['rightFullExtent', 'rightInnerExtent', 'rightDepartureInnerExtent', 'rightShelfInnerExtent'])
      if (Number.isFinite(c[key])) c[key] += amount;
    if (resize && amount > 0) {
      const old = link.circularPathData;
      c.rightDepartureInnerExtent = old.rightDepartureInnerExtent ?? old.rightInnerExtent;
      c.rightSourceLargeArcRadius = (old.rightSourceLargeArcRadius ?? old.rightLargeArcRadius) + amount;
      c.rightSmallArcRadius += amount;
    }
    if ((c.rightDepartureInnerExtent ?? c.rightInnerExtent) < c.sourceX ||
        (c.rightShelfInnerExtent ?? c.rightInnerExtent) < (c.leftShelfInnerExtent ?? c.leftInnerExtent)) return null;
  }
  if (direction * (c.verticalRightInnerExtent - c.sourceY) + 1e-6 < c.rightSmallArcRadius ||
      direction * (c.verticalLeftInnerExtent - c.targetY) + 1e-6 < c.leftSmallArcRadius) return null;
  const path = draw({...link, circularPathData: c});
  const before = circularChangedSection(link.path, axis), after = circularChangedSection(path, axis);
  return before && after ? {link, c, path, before, after} : null;
}

function compress(links, gap, axis, canMove, draw, sameTargetOnly = false) {
  const shelf = axis === 'shelf';
  const coordinate = link => link.circularPathData[shelf ? 'verticalFullExtent' : axis + 'FullExtent'];
  // Moving an already packed run as one block keeps its internal gaps.
  for (let pass = 0; pass < 12; pass++) {
    const sorted = links.slice().sort((a, b) => coordinate(a) - coordinate(b));
    const groups = new Map(sorted.map(link => [link, new Set([link])]));
    const adjacent = [];
    for (let i = 0; i < sorted.length; i++) for (let j = i + 1; j < sorted.length; j++) {
      const a = sorted[i], b = sorted[j];
      const [a0, a1] = span(a, axis), [b0, b1] = span(b, axis);
      const common = [Math.max(a0, b0), Math.min(a1, b1)];
      if (common[1] - common[0] < (shelf ? 12 : 20)) continue;
      if (sorted.slice(i + 1, j).some(l => intervalsOverlap(span(l, axis), common) >= 0.8 * (common[1] - common[0]))) continue;
      const space = coordinate(b) - coordinate(a) - half(a) - half(b);
      adjacent.push({a,b,space});
      if (space > gap + 1) continue;
      const merged = new Set([...groups.get(a), ...groups.get(b)]);
      for (const l of merged) groups.set(l, merged);
    }
    let changed = false;
    for (const {a,b,space} of adjacent.sort((a,b) => b.space - a.space)) {
      if (sameTargetOnly && a.target !== b.target) continue;
      const distance = coordinate(b) - coordinate(a) - half(a) - half(b) - gap;
      if (distance < 0.9 || groups.get(a) === groups.get(b)) continue;
      const inward = [groups.get(a), distance], outward = [groups.get(b), -distance];
      const variants = shelf ? [outward, inward] : [inward, outward];
      const trials = shelf ? variants : [1, 0.875, 0.75, 0.5, 0.25]
        .flatMap(factor => variants.map(([group, shift]) => [group, shift * factor]));
      for (const [group, sign] of trials) {
        if (Math.abs(sign) < 0.75) continue;
        const blocked = adjacent.some(({a: left, b: right}) => group.has(left) !== group.has(right) &&
          coordinate(right) - coordinate(left) + (group.has(right) ? sign : -sign) < half(left) + half(right) + gap - epsilon);
        if (blocked) continue;
        const options = axis === 'left' || (axis === 'right' && sign > 0) ? [false, true] : [false];
        for (const resizeTurn of options) {
          const changes = [...group].map(link => change(link, sign, axis, draw, resizeTurn));
          if (changes.some(x => !x) || !canMove(changes)) continue;
          for (const {link,c,path} of changes) {
            link.circularPathData = c;
            link.path = path;
          }
          changed = true;
          break;
        }
        if (changed) break;
      }
      if (changed) break;
    }
    if (!changed) break;
  }
}

function topRuns(links, gap) {
  const runs = [];
  for (const link of links) {
    const matches = runs.filter(run => run.some(other =>
      Math.abs(other.circularPathData.verticalFullExtent - link.circularPathData.verticalFullExtent)
        <= half(other) + half(link) + gap + epsilon &&
      intervalsOverlap(span(link, 'shelf'), span(other, 'shelf')) > 0));
    const group = [link];
    for (const match of matches) {
      group.push(...match);
      runs.splice(runs.indexOf(match), 1);
    }
    runs.push(group);
  }
  return runs;
}

// A packed run can still weave through itself if the shelf order disagrees
// with both side legs. Repack the run from the outside in, keeping its top
// edge and all ports fixed. Check the entire replacement before committing.
function nestTopRuns(links, gap, canMove, draw) {
  const runs = topRuns(links, gap);
  for (const run of runs) {
    run.sort((a, b) => a.circularPathData.verticalFullExtent - b.circularPathData.verticalFullExtent);
    if (!run.some((a, i) => run.slice(i + 1).some(b =>
      a.target === b.target && a.circularPathData.leftFullExtent > b.circularPathData.leftFullExtent &&
      a.circularPathData.rightFullExtent < b.circularPathData.rightFullExtent))) continue;
    let edge = run[0].circularPathData.verticalFullExtent - half(run[0]);
    run.sort((a, b) => a.circularPathData.leftFullExtent - b.circularPathData.leftFullExtent);
    const moves = run.map(link => {
      const shift = edge + half(link) - link.circularPathData.verticalFullExtent;
      edge += 2 * half(link) + gap;
      return change(link, shift, 'shelf', draw);
    });
    if (moves.every(Boolean) && canMove(moves)) {
      for (const {link, c, path} of moves) {
        link.circularPathData = c;
        link.path = path;
      }
    }
  }
}

// Staggered nodes in one column may have less room across the shelf
// than the departure radius. Keep the port turn and trim only the top bend.
export function fitShortTopShelves(graph, draw) {
  const canMove = circularMoveGuard(graph);
  for (const link of graph.links) {
    if (!regular(link) || link.circularLinkType !== 'top' ||
        link.source.column !== link.target.column) continue;
    const c = link.circularPathData;
    const room = c.rightFullExtent - c.leftInnerExtent;
    if (!(room > half(link) && room < c.rightLargeArcRadius - 1e-6)) continue;
    const next = {...c,
      rightSourceLargeArcRadius: c.rightSourceLargeArcRadius ?? c.rightLargeArcRadius,
      rightDepartureInnerExtent: c.rightDepartureInnerExtent ?? c.rightInnerExtent,
      rightLargeArcRadius: room, rightInnerExtent: c.leftInnerExtent,
      rightShelfInnerExtent: c.leftInnerExtent, verticalRightInnerExtent: c.verticalFullExtent + room};
    const path = draw({...link, circularPathData: next});
    if (canMove([{link, before: link.path, after: path, path}])) {
      link.circularPathData = next;
      link.path = path;
    }
  }
}

// A straight flow may block full closure. Lower the enclosing bundle only
// as far as the ports, bends and existing flows permit.
export function lowerNestedRuns(graph, gap, draw) {
  const links = graph.links.filter(l => ordinaryTurns(l) && l.circularLinkType === 'top');
  const canMove = circularMoveGuard(graph);
  // Temporary virtual segments can block a bottom bundle during the
  // first sweep. Retry same-target gaps against the finished paths.
  const bottom = graph.links.filter(l => regular(l) && l.circularLinkType === 'bottom');
  compress(bottom, gap, 'shelf', canMove, draw, true);

  // A self-loop may be left above its enclosing return after the return
  // moves down. Restore the inside lane before forming packed runs.
  for (const loop of links) {
    if (loop.source !== loop.target) continue;
    const c = loop.circularPathData;
    let shelf = c.verticalFullExtent;
    for (const outer of links) {
      if (outer.target !== loop.target || outer.source === loop.target) continue;
      const d = outer.circularPathData;
      const clearance = half(loop) + half(outer) + gap;
      if (d.leftFullExtent + clearance > c.leftFullExtent + epsilon ||
          d.rightFullExtent - clearance < c.rightFullExtent - epsilon) continue;
      shelf = Math.max(shelf, d.verticalFullExtent + clearance);
    }
    if (shelf <= c.verticalFullExtent + epsilon) continue;
    const move = change(loop, shelf - c.verticalFullExtent, 'shelf', draw);
    if (move && canMove([move])) {
      loop.circularPathData = move.c;
      loop.path = move.path;
    }
  }

  // A local turn can inherit the horizontal radius of a whole source
  // corridor but retain the vertical radius of its innermost lane.
  for (const link of links) {
    if (link.source === link.target || link.source.column !== link.target.column ||
        !links.some(l => l.source === link.target && l.target === link.source)) continue;
    const c = link.circularPathData;
    const radius = Math.min(c.rightSourceLargeArcRadius ?? c.rightLargeArcRadius,
      c.sourceY - c.verticalRightInnerExtent);
    if (radius <= c.rightSmallArcRadius + epsilon) continue;
    const next = {...c, rightSmallArcRadius: radius};
    const path = draw({...link, circularPathData: next});
    if (canMove([{link, before: link.path, after: path, path}])) {
      link.circularPathData = next;
      link.path = path;
    }
  }

  lowerPackedShelves(links, gap, canMove, draw);
}

function lowerPackedShelves(links, gap, canMove, draw, reserveLabels = false) {
  const runs = topRuns(links, gap);
  for (const run of runs) lower(run, false);

  // Consecutive returns can touch at a shared node without enclosing
  // each other. Once the first return is pinned by its target loop,
  // let the rest of the chain descend without splitting target bundles.
  for (const run of runs) {
    const pinned = new Set(run.filter(l => l.source === l.target).map(l => l.target));
    if (!pinned.size) continue;
    const free = run.filter(l => !pinned.has(l.target));
    for (const chain of topRuns(free, gap)) {
      if (chain.some(a => chain.some(b => a.source === b.target))) lower(chain, true);
    }
  }

  function lower(run, chain) {
    if (run.length < 2) return;
    const mixed = run.some(l => l.target !== run[0].target);
    let high = Infinity;
    let nested = false;
    for (const outer of run) {
      const c = outer.circularPathData;
      if (reserveLabels && Number.isFinite(outer.target.y0) && outer.source !== outer.target)
        high = Math.min(high, outer.target.y0 - labelClearance - half(outer) - c.verticalFullExtent);
      high = Math.min(high, c.targetY - c.leftLargeArcRadius - c.leftSmallArcRadius - c.verticalFullExtent,
        c.sourceY - c.rightSmallArcRadius - c.rightLargeArcRadius - c.verticalFullExtent);
      for (const inner of links) {
        if (run.includes(inner)) continue;
        const d = inner.circularPathData;
        if (intervalsOverlap(span(outer, 'shelf'), span(inner, 'shelf')) <= 0) continue;
        const space = half(outer) + half(inner) + gap;
        if (d.verticalFullExtent < c.verticalFullExtent) {
          const sharedNode = chain && inner.source === outer.target;
          if (!sharedNode && c.verticalFullExtent - d.verticalFullExtent <= space + 1) high = 0;
          continue;
        }
        high = Math.min(high, d.verticalFullExtent - c.verticalFullExtent - space);
        if (c.rightShelfInnerExtent != null && inner.source === outer.source &&
            inner.target !== outer.target && d.leftFullExtent > c.leftFullExtent &&
            d.rightFullExtent < c.rightFullExtent &&
            Math.abs(c.rightShelfInnerExtent - (d.rightShelfInnerExtent ?? d.rightInnerExtent)) <= epsilon)
          nested = true;
      }
    }
    if ((!nested && !mixed) || high <= 1) return;
    let low = 0, best;
    while (high - low > 0.5) {
      const shift = (high + low) / 2;
      const changes = run.map(link => change(link, shift, 'shelf', draw));
      if (changes.every(Boolean) && canMove(changes)) {
        best = changes;
        low = shift;
      } else high = shift;
    }
    if (best && low > 1) for (const {link,c,path} of best) {
      link.circularPathData = c;
      link.path = path;
    }
  }
}

export function compactCircularCorridorGaps(graph, gap, draw) {
  const canMove = circularMoveGuard(graph);
  const links = graph.links.filter(regular);
  const top = links.filter(l => l.circularLinkType === 'top');
  compress(top, gap, 'shelf', canMove, draw);
  nestTopRuns(top, gap, canMove, draw);
  const columns = new Map();
  for (const link of links) {
    if (link.circularLinkType !== 'bottom') continue;
    const column = link.source.column;
    if (!columns.has(column)) columns.set(column, []);
    columns.get(column).push(link);
  }
  for (const group of columns.values()) compress(group, gap, 'right', canMove, draw);
  const arrivals = new Map();
  for (const link of links) {
    const column = link.target.column;
    if (!arrivals.has(column)) arrivals.set(column, []);
    arrivals.get(column).push(link);
  }
  for (const group of arrivals.values()) compress(group, gap, 'left', canMove, draw);
  compress(links.filter(l => l.circularLinkType === 'bottom'), gap, 'shelf', canMove, draw);

}

// The upper shelf sweep can lift a loop over unrelated columns. Once all
// routes are drawn, shorten its legs without separating a packed frame.
export function compactRenderedLoops(graph, gap, draw, retry = false) {
  const top = graph.links.filter(l => ordinaryTurns(l) && l.circularLinkType === 'top');
  const canMove = circularMoveGuard(graph);
  // Left-leg packing can expand one side of a lower loop. Try the
  // original departure radius on both sides, keeping the ports fixed.
  for (const loop of graph.links) {
    if (loop.source !== loop.target || !ordinaryTurns(loop) ||
        loop.circularLinkType !== 'bottom') continue;
    const c = loop.circularPathData;
    const r = c.rightLargeArcRadius;
    if (c.leftLargeArcRadius <= r + epsilon || c.rightSmallArcRadius !== r ||
        Math.abs(c.sourceY - c.targetY) > epsilon) continue;
    const y = Math.max(c.sourceY + 2 * r + gap, (loop.source.y1 ?? c.sourceY) + half(loop) + gap);
    if (y > c.verticalFullExtent) continue;
    const next = {...c, leftLargeArcRadius: r, leftSmallArcRadius: r,
      leftFullExtent: c.leftInnerExtent - r, verticalFullExtent: y,
      verticalLeftInnerExtent: y - r, verticalRightInnerExtent: y - r};
    if (Number.isFinite(c.verticalBuffer)) next.verticalBuffer += y - c.verticalFullExtent;
    const path = draw({...loop, circularPathData: next});
    if (canMove([{link: loop, before: loop.path, after: path, path}])) {
      loop.circularPathData = next;
      loop.path = path;
    }
  }
  for (const loop of top) {
    if (loop.source !== loop.target) continue;
    const c = loop.circularPathData;
    const labelHeight = Math.max(28, (loop.width || 0) + 18);
    let limit = Math.min(c.sourceY - labelHeight,
      c.sourceY - c.rightLargeArcRadius - c.rightSmallArcRadius - gap,
      c.targetY - c.leftLargeArcRadius - c.leftSmallArcRadius - gap);
    if (Number.isFinite(loop.source.y0))
      limit = Math.min(limit, loop.source.y0 - half(loop) - gap);
    for (const other of top) {
      if (other === loop || intervalsOverlap(span(loop, 'shelf'), span(other, 'shelf')) <= 0) continue;
      const y = other.circularPathData.verticalFullExtent;
      const clearance = half(loop) + half(other) + gap;
      // A through-route may already cross both legs. Moving the whole
      // loop inside it removes those crossings. Check the final contour.
      if (y <= c.verticalFullExtent && c.verticalFullExtent - y <= clearance + epsilon &&
               (other.target === loop.target || other.source === loop.source)) {
        limit = c.verticalFullExtent;
        break;
      }
    }
    if (limit <= c.verticalFullExtent + epsilon) continue;
    const move = change(loop, limit - c.verticalFullExtent, 'shelf', draw);
    if (move && canMove([move])) {
      loop.circularPathData = move.c;
      loop.path = move.path;
    }
  }
  // A self-loop moved above may have released a previously blocked run.
  if (retry) lowerPackedShelves(top, gap, canMove, draw, true);
  // A label sits 8px above the node. Leave room for its ascent and halo
  // without pulling unrelated arrivals away from their own columns.
  for (const run of topRuns(top.filter(regular), gap)) {
    if (run.length < 2 || run.some(l => l.target !== run[0].target)) continue;
    const shift = Math.min(0, ...run.map(l => Number.isFinite(l.target.y0)
      ? l.target.y0 - labelClearance - half(l) - l.circularPathData.verticalFullExtent : 0));
    if (shift >= -epsilon) continue;
    const moves = run.map(l => change(l, shift, 'shelf', draw));
    if (moves.every(Boolean) && canMove(moves)) {
      for (const {link,c,path} of moves) {
        link.circularPathData = c;
        link.path = path;
      }
    }
  }
  const returns = graph.links.filter(regular);
  nestLocalReturns(returns, gap, canMove, draw);
  tightenArrivalTurns(returns, gap, canMove, draw);
  separateInterleavedShelves(top, gap, canMove, draw);
}

// With interleaved endpoints one crossing is necessary. Keep it off
// parallel shelves by lifting the nested returns to the preceding column
// together, including enclosing routes that share their arrival.
function separateInterleavedShelves(top, gap, canMove, draw) {
  const arrivals = new Map();
  for (const link of top) {
    if (!regular(link)) continue;
    if (!arrivals.has(link.target)) arrivals.set(link.target, []);
    arrivals.get(link.target).push(link);
  }
  for (const group of arrivals.values()) {
    if (group.length < 2) continue;
    group.sort((a,b) => b.circularPathData.leftFullExtent - a.circularPathData.leftFullExtent);
    const first = group[0], c = first.circularPathData;
    if (!(first.source.column > first.target.column) ||
        group.some((l,i) => i && l.circularPathData.rightFullExtent <= group[i-1].circularPathData.rightFullExtent)) continue;
    let edge = Infinity;
    for (const other of top) {
      const d = other.circularPathData;
      if (other.target.column !== first.source.column || other.source.column <= first.source.column ||
          d.leftFullExtent <= c.leftFullExtent || d.rightFullExtent <= c.rightFullExtent ||
          intervalsOverlap(span(first, 'shelf'), span(other, 'shelf')) <= 0 ||
          Math.abs(c.verticalFullExtent - d.verticalFullExtent) >= half(first) + half(other) - epsilon) continue;
      for (const peer of arrivals.get(other.target) || []) {
        if (peer.source.column > first.source.column &&
            intervalsOverlap(span(first, 'shelf'), span(peer, 'shelf')) > 0)
          edge = Math.min(edge, peer.circularPathData.verticalFullExtent - half(peer) - gap);
      }
    }
    if (!Number.isFinite(edge)) continue;
    const boundary = edge;
    const moves = [];
    for (const link of group) {
      const shift = edge - half(link) - link.circularPathData.verticalFullExtent;
      if (shift >= 0) break;
      moves.push(change(link, shift, 'shelf', draw));
      edge -= 2 * half(link) + gap;
    }
    if (moves.length && moves.every(Boolean) && canMove(moves)) {
      for (const {link,c,path} of moves) {
        link.circularPathData = c;
        link.path = path;
      }
      // Beyond the short returns the enclosing lanes can rejoin the
      // adjacent bundle. Keep both sets of turns tangent to their shelves.
      const last = group.filter(l => l.source.column === first.source.column);
      const long = moves.map(m => m.link).filter(l => l.source.column > first.source.column);
      if (!long.length) continue;
      const base = long[0].circularPathData.verticalFullExtent;
      const drop = boundary - half(long[0]) - base;
      const start = Math.max(...last.map(l => l.circularPathData.rightFullExtent + half(l))) + gap;
      if (drop <= epsilon) continue;
      const width = Math.max(4 * drop, 4 * half(long[0]));
      const bends = long.map(link => {
        const old = link.circularPathData;
        const move = change(link, drop, 'shelf', draw);
        if (!move) return null;
        const c = move.c;
        const x = start + (base - old.verticalFullExtent) * drop / width;
        if (x + width > (c.rightShelfInnerExtent ?? c.rightInnerExtent) ||
            x < (c.leftShelfInnerExtent ?? c.leftInnerExtent)) return null;
        c.verticalLeftInnerExtent = old.verticalLeftInnerExtent;
        c.shelfTransition = {start:x, mid:x + width/2, end:x + width, y:old.verticalFullExtent};
        const path = draw({...link,circularPathData:c});
        return {link,c,path,before:link.path,after:path};
      });
      if (bends.every(Boolean) && canMove(bends)) {
        for (const {link,c,path} of bends) {
          link.circularPathData = c;
          link.path = path;
        }
      }
    }
  }
}

// A return within the source column can be assigned the outside lane
// even when both the departure ports and the shelves require it inside.
function nestLocalReturns(links, gap, canMove, draw) {
  for (const inner of links) {
    if (inner.source.column !== inner.target.column) continue;
    const sign = side(inner);
    for (const outer of links) {
      if (outer.source !== inner.source || outer.target.column >= inner.source.column ||
          side(outer) !== sign) continue;
      const a = inner.circularPathData, b = outer.circularPathData;
      const spacing = half(inner) + half(outer) + gap;
      const shelfDistance = sign * (b.verticalFullExtent - a.verticalFullExtent);
      const portDistance = sign * (a.sourceY - b.sourceY);
      if (b.leftFullExtent >= a.leftFullExtent || portDistance < spacing - gap - epsilon) continue;
      // The legs may already be nested but the local shelf can sit
      // outside the longer return. Insert it below the enclosing shelf,
      // bringing its packed neighbors down with it.
      if (sign < 0 && b.rightFullExtent - a.rightFullExtent >= spacing - epsilon &&
          shelfDistance < -spacing && b.verticalFullExtent + half(inner) + labelClearance <=
          (inner.target.y0 ?? a.targetY)) {
        const run = topRuns(links.filter(l => side(l) < 0), gap).find(r => r.includes(inner));
        if (run.includes(outer) || run.some(l => l.circularPathData.verticalFullExtent > a.verticalFullExtent)) continue;
        const moves = run.map(l => change(l, -shelfDistance - (l === inner ? 0 : spacing), 'shelf', draw));
        moves.push(change(outer, -spacing, 'shelf', draw));
        if (moves.every(Boolean) && canMove(moves)) {
          for (const {link,c,path} of moves) {
            link.circularPathData = c;
            link.path = path;
          }
        }
        continue;
      }
      if (a.rightFullExtent <= b.rightFullExtent || shelfDistance < spacing - epsilon) continue;

      const local = {...a}, enclosing = {...b};
      if (Math.abs(shelfDistance - spacing) <= epsilon && Math.abs(portDistance - spacing) <= epsilon) {
        // Packed ports and shelves allow two concentric quarter turns.
        const start = b.rightDepartureInnerExtent ?? b.rightInnerExtent;
        const radius = a.rightLargeArcRadius;
        if (Math.abs(radius - a.rightSmallArcRadius) > epsilon ||
            start < a.sourceX || start < (a.leftShelfInnerExtent ?? a.leftInnerExtent)) continue;
        for (const [c,r] of [[local, radius], [enclosing, radius + spacing]]) {
          c.rightInnerExtent = c.rightShelfInnerExtent = c.rightDepartureInnerExtent = start;
          c.rightLargeArcRadius = c.rightSmallArcRadius = c.rightSourceLargeArcRadius = r;
          c.rightFullExtent = start + r;
          c.verticalRightInnerExtent = c.verticalFullExtent - sign * r;
        }
      } else {
        // Separate shelf heights: keep the short shelf's tangent fixed.
        const shift = a.rightFullExtent - b.rightFullExtent;
        local.rightFullExtent -= shift;
        local.rightLargeArcRadius -= shift;
        local.rightSmallArcRadius -= shift;
        local.rightSourceLargeArcRadius = (a.rightSourceLargeArcRadius ?? a.rightLargeArcRadius) - shift;
        local.verticalRightInnerExtent += sign * shift;
        if (Math.min(local.rightLargeArcRadius, local.rightSmallArcRadius,
            local.rightSourceLargeArcRadius) <= half(inner)) continue;
        for (const key of ['rightFullExtent','rightInnerExtent','rightDepartureInnerExtent','rightShelfInnerExtent'])
          if (Number.isFinite(enclosing[key])) enclosing[key] += spacing;
      }
      if ([local,enclosing].some(c => sign * (c.verticalRightInnerExtent - c.sourceY) <
          c.rightSmallArcRadius - 1e-6)) continue;
      const moves = [inner,outer].map((link,i) => {
        const c = i ? enclosing : local;
        const path = draw({...link,circularPathData:c});
        return {link,c,path,before:link.path,after:path};
      });
      if (canMove(moves)) for (const {link,c,path} of moves) {
        link.circularPathData = c;
        link.path = path;
      }
    }
  }
}

// Once the final shelves are in place, an upward return to a lower node
// can leave unused space inside the downward turns around it. Keep the
// shared tangents and reduce both radii of every lane by the same amount.
function tightenArrivalTurns(links, gap, canMove, draw) {
  const arrivals = new Map();
  for (const link of links) {
    if (side(link) !== 1 || link.source.column <= link.target.column) continue;
    if (!arrivals.has(link.target)) arrivals.set(link.target, []);
    arrivals.get(link.target).push(link);
  }
  for (const local of links) {
    if (side(local) !== -1 || local.source.column !== local.target.column) continue;
    const group = arrivals.get(local.source);
    if (!group || group.length < 2) continue;
    const turn = local.circularPathData;
    let shift = Infinity;
    for (const link of group) {
      const c = link.circularPathData;
      if (Math.abs(c.leftInnerExtent - turn.leftInnerExtent) > epsilon ||
          Math.abs(c.leftLargeArcRadius - c.leftSmallArcRadius) > epsilon ||
          intervalsOverlap(span(local, 'left'), span(link, 'left')) <= 0) {
        shift = 0;
        break;
      }
      shift = Math.min(shift, turn.leftFullExtent - c.leftFullExtent - half(local) - half(link) - gap);
    }
    if (shift <= epsilon) continue;
    const moves = group.map(link => change(link, shift, 'left', draw, true));
    if (moves.every(Boolean) && canMove(moves)) {
      for (const {link,c,path} of moves) {
        link.circularPathData = c;
        link.path = path;
      }
    }
  }
}
