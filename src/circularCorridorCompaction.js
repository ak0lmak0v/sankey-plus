import { improvesBridge, circularMoveGuard, circularChangedSection } from './rightTurnCompaction.js';

const half = link => Math.max(1, link.width || 0) / 2;
const epsilon = 0.2;
const labelClearance = 20;

function ordinaryTurns(link) {
  const c = link.circularPathData;
  return link.circular && !link.isVirtual && c &&
    !c.rightTransition && !c.shelfTransition && !c.sourcePortWrap && !c.mirroredSourceRadius &&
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

function compress(links, gap, axis, canMove, draw, sameTargetOnly = false, oppositeOnly = false) {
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
      if (oppositeOnly && (side(a) === side(b) || a.source === b.source)) continue;
      if (sameTargetOnly && a.target !== b.target) continue;
      const distance = coordinate(b) - coordinate(a) - half(a) - half(b) - gap;
      if (distance < 0.9 || groups.get(a) === groups.get(b)) continue;
      const inward = [groups.get(a), distance], outward = [groups.get(b), -distance];
      const variants = oppositeOnly ? [outward] : shelf ? [outward, inward] : [inward, outward];
      const trials = shelf || oppositeOnly ? variants : [1, 0.875, 0.75, 0.5, 0.25]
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
      if (Number.isFinite(outer.source.y0) && outer.source !== outer.target)
        high = Math.min(high, outer.source.y0 - labelClearance - half(outer) - c.verticalFullExtent);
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
  compactUpperLoops(top, gap, canMove, draw);
  // A self-loop moved above may have released a previously blocked run.
  if (retry) lowerPackedShelves(top, gap, canMove, draw, true);
  // A label sits 8px above the node. Leave room for its ascent and halo
  // without pulling unrelated arrivals away from their own columns.
  for (const run of topRuns(top.filter(regular), gap)) {
    const sharedTarget = run.length > 1 && run.every(l => l.target === run[0].target);
    let shift = 0;
    for (const link of run) {
      const edge = link.circularPathData.verticalFullExtent + half(link);
      if (sharedTarget && Number.isFinite(link.target.y0))
        shift = Math.min(shift, link.target.y0 - labelClearance - edge);
      if (Number.isFinite(link.source.y0) && edge <= link.source.y0)
        shift = Math.min(shift, link.source.y0 - labelClearance - edge);
    }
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

function compactUpperLoops(top, gap, canMove, draw) {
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
        // Keep close-fitting nested turns together. For a remote shelf,
        // leave the centered percentage 16px above the node title (y0 - 8).
        const middle = loop.source.y0 - 24;
        limit = Math.min(limit, 2 * middle - c.sourceY);
        if (!Number.isFinite(limit) || limit - c.verticalFullExtent < labelClearance)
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

// Keep the exterior lanes selected by the router. A shortcut between
// stacked nodes reverses the arrival bend and cuts through the title.
export function bridgeReciprocalReturns(graph, gap, baseRadius, draw) {
  settleUpperShelves(graph, gap, draw);
  trimDetachedTurns(graph, gap, baseRadius, draw);
  refineDepartures(graph, draw);
  // A top route around a neighbouring node can sit directly
  // outside its self-loop instead of enclosing the whole column.
  for (const link of graph.links) {
    if (!regular(link) || side(link) !== -1 ||
        link.source.column !== link.target.column || !(link.source.y0 > link.target.y1)) continue;
    const loops = graph.links.filter(o => ordinaryTurns(o) && o.source === link.target &&
      o.target === link.target && side(o) === -1);
    if (!loops.length) continue;
    const a = link.circularPathData;
    const y = Math.min(link.target.y0-labelClearance-half(link),
      ...loops.map(o => o.circularPathData.verticalFullExtent-half(o)-gap-half(link)));
    if (y <= a.verticalFullExtent || y+a.leftLargeArcRadius > a.targetY-a.leftSmallArcRadius ||
        y+a.rightLargeArcRadius > a.sourceY-a.rightSmallArcRadius ||
        graph.nodes.some(n => !n.virtual && n.column === link.target.column &&
          y+half(link)>n.y0-labelClearance && y-half(link)<n.y1)) continue;
    const dy = y-a.verticalFullExtent;
    const c = {...a,verticalFullExtent:y,verticalLeftInnerExtent:a.verticalLeftInnerExtent+dy,
      verticalRightInnerExtent:a.verticalRightInnerExtent+dy,verticalBuffer:(a.verticalBuffer||0)-dy};
    const path = draw({...link,circularPathData:c});
    if (improvesBridge(graph,link,null,path)) Object.assign(link,{circularPathData:c,path});
  }
  reuniteUpperReturns(graph, gap, draw);
  insetDescendingReturns(graph, gap, baseRadius, draw);
  packSplitDepartures(graph, gap, draw);
  compactOppositeTurns(graph, gap, baseRadius, draw);
  alignPackedDepartures(graph, gap, draw);
  // A neighbouring shelf may have moved away since the first pass.
  compactUpperLoops(graph.links.filter(l => ordinaryTurns(l) && side(l) < 0),
    gap, circularMoveGuard(graph), draw);
  tuckUpperDepartures(graph, gap, draw);
  separateStackedReturns(graph, gap, draw);
}

// An exterior return may share a lane with a through-route, particularly
// when source order is fixed. Crossings are allowed, coincident runs are
// not. Move only the stacked return and keep both ports fixed.
function separateStackedReturns(graph, gap, draw) {
  const links = graph.links.filter(l => l.circular && !l.isVirtual && l.circularPathData);
  const local = links.filter(l => regular(l) && l.source.column === l.target.column &&
    (l.source.y1 < l.target.y0 || l.target.y1 < l.source.y0));
  for (const link of local) hugTargetLoop(link, links, graph.nodes, gap, draw);
  for (const axis of ['shelf','right']) {
    const shelf = axis === 'shelf';
    const key = shelf ? 'verticalFullExtent' : 'rightFullExtent';
    for (const link of local) {
      const sign = shelf ? side(link) : 1;
      const start = sign * link.circularPathData[key];
      const range = span(link, axis);
      const occupied = [];
      for (const other of links) {
        if (link === other || (shelf ? side(other) !== sign : other.source.column !== link.source.column) ||
            intervalsOverlap(range, span(other,axis)) <= 0) continue;
        const center = sign * other.circularPathData[key];
        const radius = half(link) + half(other);
        occupied.push([center-radius,center+radius]);
      }
      let next = start;
      for (const [low,high] of occupied.sort((a,b) => a[0]-b[0])) {
        if (next > low+1e-6 && next < high-1e-6) next = high+gap;
      }
      if (next === start) continue;
      const move = change(link, sign*(next-start), axis, draw);
      if (move) Object.assign(link,{circularPathData:move.c,path:move.path});
    }
  }
  nestLoopDepartures(graph, local, links, gap, draw);
  // Opposite bands can still share a vertical corridor. Fit a packed
  // departure run against the rising leg from the lower node.
  const columns = new Map();
  for (const link of links.filter(regular)) {
    if (!columns.has(link.source.column)) columns.set(link.source.column, []);
    columns.get(link.source.column).push(link);
  }
  const canMove = circularMoveGuard(graph);
  for (const group of columns.values()) {
    if (group.some(l => side(l)<0) && group.some(l => side(l)>0))
      compress(group, gap, 'right', canMove, draw, false, true);
  }
}

// At a shared node the arrival can step up from a distant shelf. Use its
// local height to tuck a shorter departure underneath the long return.
function tuckUpperDepartures(graph, gap, draw) {
  const canMove = circularMoveGuard(graph);
  for (const arrival of graph.links) {
    const a = arrival.circularPathData;
    if (arrival.circularLinkType !== 'top' || !a?.shelfTransition || arrival.isVirtual) continue;
    const step = a.shelfTransition;
    for (const link of graph.links) {
      if (link.source !== arrival.target || !regular(link) || side(link) > 0 ||
          link.target.column >= link.source.column) continue;
      const c = link.circularPathData;
      const spacing = half(arrival) + half(link) + gap;
      if (Math.abs(step.y - c.verticalFullExtent - spacing) > epsilon ||
          c.rightFullExtent >= step.start || span(link,'shelf')[1] <= a.leftInnerExtent) continue;
      const y = step.y + spacing;
      if (graph.nodes.some(n => !n.virtual && n.x1 >= c.leftFullExtent && n.x0 <= c.rightFullExtent &&
          y + half(link) > n.y0 - labelClearance && y - half(link) < n.y1)) continue;
      const move = change(link, y - c.verticalFullExtent, 'shelf', draw);
      if (move && canMove([move])) {
        link.circularPathData = move.c;
        link.path = move.path;
      }
    }
  }
}

// A descending return can inherit the outer bend of a longer route
// despite crossing a whole bundle of upward departures from its target.
// Try the lane immediately inside that bundle, keeping the tangents fixed.
function insetDescendingReturns(graph, gap, baseRadius, draw) {
  const links = graph.links.filter(regular);
  const canMove = circularMoveGuard(graph);
  for (const link of links) {
    const a = link.circularPathData;
    const min = baseRadius + half(link);
    if (side(link) < 0 || link.source.column !== link.target.column ||
        !(link.source.y1 < link.target.y0) || a.rightLargeArcRadius < 3*min ||
        Math.abs(a.rightLargeArcRadius-a.rightSmallArcRadius) > epsilon) continue;
    const up = links.filter(o => o.source === link.target && side(o) < 0 &&
      intervalsOverlap(span(o,'right'),span(link,'right')) > 0)
      .sort((u,v) => u.circularPathData.rightFullExtent-v.circularPathData.rightFullExtent);
    if (up.length < 2 || !up.some(o=>o.target===link.source)) continue;
    const inner = up[0], outer = up[up.length-1], b = outer.circularPathData;
    const spacing = half(link)+half(outer)+gap;
    if (Math.abs(a.rightFullExtent-b.rightFullExtent-spacing)>epsilon) continue;
    const x = inner.circularPathData.rightFullExtent-half(inner)-half(link)-gap;
    const r = x-a.rightInnerExtent;
    if (r < min || r >= a.rightLargeArcRadius || a.rightInnerExtent < a.sourceX) continue;
    function move(l,c) {
      const path = draw({...l,circularPathData:c});
      return {link:l,c,path,before:l.path,after:path};
    }
    const moves = [move(link,{...a,rightFullExtent:x,rightSourceLargeArcRadius:r,
      rightSmallArcRadius:r,rightLargeArcRadius:r,rightDepartureInnerExtent:a.rightInnerExtent,
      rightShelfInnerExtent:a.rightInnerExtent,verticalRightInnerExtent:a.verticalFullExtent-r})];
    // Keep the outside leg alongside the next return past the old bend.
    const turn = b.rightSmallArcRadius-spacing;
    if (turn < baseRadius+half(outer)) continue;
    moves.push(move(outer,{...b,rightSmallArcRadius:turn,rightSourceLargeArcRadius:turn,
      rightDepartureInnerExtent:b.rightFullExtent-turn}));
    // Moving the inner return exposes its old slot. Close it with the
    // enclosing return, shortening the opposing bend by the same amount.
    const enclosing = links.filter(o => o !== link && o.target === link.target &&
      o.source.column === link.source.column && side(o) > 0 &&
      o.circularPathData.rightFullExtent > a.rightFullExtent &&
      intervalsOverlap(span(o,'right'),span(link,'right')) > 0)
      .sort((u,v) => u.circularPathData.rightFullExtent-v.circularPathData.rightFullExtent);
    const packed = moves.slice();
    let edge = b.rightFullExtent+half(outer)+gap;
    for (const o of enclosing) {
      const d = o.circularPathData;
      const next = edge+half(o);
      const shift = d.rightFullExtent-next;
      const radius = d.rightLargeArcRadius-shift;
      if (shift <= epsilon || radius < baseRadius+half(o) ||
          Math.abs(d.rightLargeArcRadius-d.rightSmallArcRadius)>epsilon ||
          Math.abs(d.rightFullExtent-d.rightInnerExtent-d.rightLargeArcRadius)>epsilon) break;
      packed.push(move(o,{...d,rightFullExtent:next,rightSourceLargeArcRadius:radius,
        rightSmallArcRadius:radius,rightLargeArcRadius:radius,rightDepartureInnerExtent:d.rightInnerExtent,
        rightShelfInnerExtent:d.rightInnerExtent,verticalRightInnerExtent:d.verticalFullExtent-radius}));
      edge = next+half(o)+gap;
    }
    if (packed.length > moves.length) {
      const shift = enclosing[0].circularPathData.rightFullExtent-packed[2].c.rightFullExtent;
      const radius = turn-shift;
      if (radius >= baseRadius+half(outer)) {
        packed[1] = move(outer,{...b,rightSmallArcRadius:radius,rightSourceLargeArcRadius:radius,
          rightDepartureInnerExtent:b.rightFullExtent-radius});
        if (canMove(packed)) {
          for (const {link,c,path} of packed) Object.assign(link,{path,circularPathData:c});
          continue;
        }
      }
    }
    if (canMove(moves)) for (const {link,c,path} of moves) Object.assign(link,{path,circularPathData:c});
  }
}

// A local loop can occupy one slot in an otherwise contiguous set of
// upper returns. Move the interrupted shelves together, preserving their
// order and leaving every port and vertical lane in its original place.
function reuniteUpperReturns(graph, gap, draw) {
  const links = graph.links.filter(l => regular(l) && side(l) < 0);
  const canMove = circularMoveGuard(graph);
  packChainedReturns(links, gap, canMove, draw);
  const height = l => l.circularPathData.verticalFullExtent;
  for (const run of topRuns(links, gap)) {
    if (run.length < 3) continue;
    run.sort((a,b) => height(a)-height(b));
    for (let i=0; i<run.length-2; i++) {
      const first = run[i];
      if (first.source.column <= first.target.column || run[i+1].target === first.target) continue;
      let end = run.length-1;
      while (end > i && run[end].target !== first.target) end--;
      if (end <= i+1) continue;
      const block = run.slice(i+1,end+1);
      if (!block.every(l => l.source.column === first.source.column &&
          (l.target === first.target || l.target.column === first.source.column))) continue;
      const ordered = block.filter(l => l.target === first.target)
        .concat(block.filter(l => l.target !== first.target));
      let edge = height(first)+half(first)+gap;
      const moves = ordered.map(l => {
        const move = change(l,edge+half(l)-height(l),'shelf',draw);
        edge += 2*half(l)+gap;
        return move;
      });
      if (Math.abs(edge-gap-height(run[end])-half(run[end])) > epsilon ||
          !moves.every(m => m && m.c.verticalFullExtent+half(m.link)+labelClearance <=
            Math.min(m.link.source.y0,m.link.target.y0)) || !canMove(moves)) continue;
      for (const {link,c,path} of moves) Object.assign(link,{circularPathData:c,path});
      run.splice(i+1,block.length,...ordered);
      i = end-1;
    }
  }
}

function refineDepartures(graph, draw) {
  const canMove = circularMoveGuard(graph);
  const links = graph.links.filter(regular);
  for (const link of links) {
    const a = link.circularPathData;
    const rx = a.rightSourceLargeArcRadius ?? a.rightLargeArcRadius;
    const ry = a.rightSmallArcRadius;
    // Inter-column returns can recover the full circular departure once
    // the shelf has moved. Local loops share the space between ports.
    if (link.source.column === link.target.column || rx < 1.5*ry || side(link)*(a.verticalRightInnerExtent-a.sourceY) < rx) continue;
    const c = {...a,rightSmallArcRadius:rx};
    const path = draw({...link,circularPathData:c});
    if (canMove([{link,path,before:link.path,after:path}])) Object.assign(link,{path,circularPathData:c});
  }
}

// A shelf can touch a longer route that is pinned by a distant column.
// Descend only the independent end of that run. For stepped shelves both
// levels and all lanes passing under the step must move together.
function settleUpperShelves(graph, gap, draw) {
  const top = graph.links.filter(l => l.circularLinkType === 'top' &&
    (regular(l) || l.circularPathData?.shelfTransition));
  const canMove = circularMoveGuard(graph);
  function lower(group) {
    if (group.length < 2) return;
    let room = Infinity;
    for (const l of group) {
      const c = l.circularPathData;
      room = Math.min(room, c.targetY-c.leftSmallArcRadius-c.verticalLeftInnerExtent,
        c.sourceY-c.rightSmallArcRadius-c.verticalRightInnerExtent,
        Math.min(l.source.y0,l.target.y0)-labelClearance-half(l)-c.verticalFullExtent);
    }
    if (!Number.isFinite(room) || room < labelClearance) return;
    for (const amount of [room-gap, room*0.75, room/2]) {
      if (amount <= 0) continue;
      const moves = group.map(link => {
        const c = {...link.circularPathData};
        c.verticalFullExtent += amount;
        c.verticalRightInnerExtent += amount;
        c.verticalLeftInnerExtent += amount;
        if (Number.isFinite(c.verticalBuffer)) c.verticalBuffer -= amount;
        if (c.shelfTransition) c.shelfTransition = {...c.shelfTransition, y:c.shelfTransition.y+amount};
        const path = draw({...link,circularPathData:c});
        return {link,c,path,before:link.path,after:path};
      });
      if (!canMove(moves)) continue;
      for (const {link,c,path} of moves) {
        link.circularPathData = c;
        link.path = path;
      }
      // If the high route continues past this local run, let its source
      // end follow the run without lowering the distant arrival.
      for (const link of top) {
        if (group.includes(link) || !regular(link)) continue;
        const a = link.circularPathData;
        const inner = group.find(l => l.source === link.source && l.target.column > link.target.column &&
          Math.abs(l.circularPathData.verticalFullExtent-amount-a.verticalFullExtent-half(l)-half(link)-gap)<epsilon);
        if (!inner || amount < labelClearance) continue;
        const end = (inner.target.x0 + inner.target.x1)/2;
        if (!Number.isFinite(end)) continue;
        const start = end - amount;
        if (start <= a.leftInnerExtent || end >= (a.rightShelfInnerExtent ?? a.rightInnerExtent)) continue;
        const c = {...a,verticalFullExtent:a.verticalFullExtent+amount,
          verticalRightInnerExtent:a.verticalRightInnerExtent+amount,
          shelfTransition:{start,mid:(start+end)/2,end,y:a.verticalFullExtent}};
        if (Number.isFinite(c.verticalBuffer)) c.verticalBuffer -= amount;
        if (c.verticalRightInnerExtent > c.sourceY-c.rightSmallArcRadius) continue;
        const path = draw({...link,circularPathData:c});
        if (canMove([{link,path,before:link.path,after:path}])) {
          link.circularPathData = c;
          link.path = path;
        }
      }
      break;
    }
  }
  for (const run of topRuns(top, gap)) {
    if (run.some(l => l.circularPathData.shelfTransition)) {
      const left = Math.min(...run.map(l => l.circularPathData.leftFullExtent));
      const right = Math.max(...run.map(l => l.circularPathData.rightFullExtent));
      const limit = Math.min(...run.map(l => l.source.y0));
      lower(top.filter(l => l.circularPathData.leftFullExtent >= left &&
        l.circularPathData.rightFullExtent <= right && l.circularPathData.verticalFullExtent < limit));
      continue;
    }
    const columns = new Set(run.map(l => l.source.column));
    for (const column of columns) {
      const local = run.filter(l => l.source.column === column && l.target.column >= column-1);
      if (local.some(l => l.target.column === column) && local.some(l => l.target.column < column))
        lower(local);
    }
  }
}

// A port turn only needs a large radius when it wraps a neighbouring lane.
// Keep the vertical track and shelf fixed, shortening just the detached
// corner. Never flatten a concentric pair or extend a turn into a node.
function trimDetachedTurns(graph, gap, baseRadius, draw) {
  const links = graph.links.filter(ordinaryTurns);
  const canMove = circularMoveGuard(graph);
  for (const link of links) {
    if (link.source === link.target) continue;
    const radius = baseRadius + half(link);
    for (const axis of ['left','right']) {
      const right = axis === 'right';
      const a = link.circularPathData;
      const small = a[axis+'SmallArcRadius'];
      if (small < 3*radius) continue;
      const port = right ? 'source' : 'target';
      const y = a[port+'Y'];
      const x = a[axis+'FullExtent'];
      const extra = [y+side(link)*radius, y+side(link)*small].sort((a,b) => a-b);
      // Keep neighbouring concentric turns. Extending a straight leg
      // alongside a distant lane would also expose an apparent gap.
      if (links.some(other => {
        if (other === link || other[port].column !== link[port].column) return false;
        const d = other.circularPathData;
        const space = half(other)+half(link)+gap+epsilon;
        if (Math.abs(d[axis+'FullExtent']-x) > space)
          return intervalsOverlap(span(other,axis), extra) > 0;
        return side(other) === side(link) && Math.abs(d[port+'Y']-y) <= space;
      })) continue;
      const c = {...a};
      if (right) {
        if (x-radius < a.sourceX) continue;
        c.rightSmallArcRadius = c.rightSourceLargeArcRadius = radius;
        c.rightDepartureInnerExtent = x-radius;
      } else {
        if (x+radius > a.targetX) continue;
        c.leftShelfArcRadius = c.leftShelfVerticalRadius = a.leftLargeArcRadius;
        c.leftShelfInnerExtent = a.leftShelfInnerExtent ?? a.leftInnerExtent;
        c.leftSmallArcRadius = c.leftLargeArcRadius = radius;
        c.leftInnerExtent = x+radius;
      }
      const path = draw({...link,circularPathData:c});
      if (canMove([{link,path,before:link.path,after:path}])) {
        link.path = path;
        link.circularPathData = c;
      }
    }
  }
}

// A short return between the two sources can split an otherwise
// concentric bundle. Move it inside and close the vacated lane together.
function packSplitDepartures(graph, gap, draw) {
  let canMove;
  for (const local of graph.links) {
    if (!regular(local) || local.source.column !== local.target.column) continue;
    const sign = side(local);
    const a = local.circularPathData;
    for (const outer of local.source.sourceLinks ?? []) {
      if (!regular(outer) || side(outer) !== sign || outer.target.column >= local.source.column) continue;
      const b = outer.circularPathData;
      if (Math.abs(b.rightFullExtent-a.rightFullExtent-half(local)-half(outer)-gap) > epsilon) continue;
      for (const inner of local.target.sourceLinks ?? []) {
        if (!regular(inner) || side(inner) !== sign || inner.target !== outer.target) continue;
        const c = inner.circularPathData;
        const spacing = half(inner)+half(outer)+gap;
        if (Math.abs(sign*(b.verticalFullExtent-c.verticalFullExtent)-spacing) > epsilon ||
            Math.abs(a.rightFullExtent-c.rightFullExtent-half(inner)-half(local)-gap) > epsilon) continue;
        const x = b.rightFullExtent-spacing;
        const moves = [turn(inner,x),turn(local,x-half(inner)-half(local)-gap)];
        if (!moves.every(Boolean)) continue;
        canMove ??= circularMoveGuard(graph);
        if (!canMove(moves)) continue;
        for (const {link,c,path} of moves) Object.assign(link,{circularPathData:c,path});
        if (sign < 0) {
          // Below the shorter departure the local return can follow
          // the outer leg. Above its shelf the reverse can follow the inner leg.
          follow(local, a.rightFullExtent, c.sourceY, false);
          for (const reverse of inner.source.sourceLinks ?? []) {
            if (reverse.target !== local.source || !regular(reverse) || side(reverse) !== sign) continue;
            const d = local.circularPathData;
            if (Math.abs(d.rightFullExtent-reverse.circularPathData.rightFullExtent-
                half(local)-half(reverse)-gap) > epsilon) continue;
            follow(reverse,x-half(inner)-half(reverse)-gap,d.verticalFullExtent-half(local)-gap,true);
          }
        }
      }
    }
  }

  // Shift only the exposed portion of a right leg. Both ends of the
  // cubic have vertical tangents and the unchanged turn keeps its radius.
  function follow(link,x,boundary,atShelf) {
    const c = {...link.circularPathData};
    const delta = x-c.rightFullExtent;
    if (delta <= epsilon || c.rightTransition) return;
    const length = Math.max(12,2*delta);
    const start = atShelf ? boundary : boundary+length;
    const end = start-length;
    c.rightTransition = {x:atShelf ? c.rightFullExtent : x,start,end,mid:(start+end)/2};
    c.rightSourceLargeArcRadius ??= c.rightLargeArcRadius;
    if (atShelf) {
      c.rightFullExtent = x;
      c.rightLargeArcRadius += delta;
      c.verticalRightInnerExtent += delta;
    } else {
      c.rightSourceLargeArcRadius += delta;
      c.rightSmallArcRadius += delta;
    }
    if (c.sourceY-c.rightSmallArcRadius < start+length ||
        c.verticalRightInnerExtent > end-length) return;
    const path = draw({...link,circularPathData:c});
    if (canMove([{link,path,before:link.path,after:path}])) Object.assign(link,{circularPathData:c,path});
  }

  function turn(link,x) {
    const c = {...link.circularPathData};
    const radius = x-(c.rightShelfInnerExtent ?? c.rightInnerExtent);
    const departure = x-(c.rightDepartureInnerExtent ?? c.rightInnerExtent);
    if (!(Math.min(radius,departure) > half(link))) return null;
    c.rightFullExtent = x;
    c.rightLargeArcRadius = radius;
    c.rightSourceLargeArcRadius = departure;
    c.rightSmallArcRadius = Math.min(c.rightSmallArcRadius,departure);
    c.verticalRightInnerExtent = c.verticalFullExtent-side(link)*radius;
    if (side(link)*(c.verticalRightInnerExtent-c.sourceY) < c.rightSmallArcRadius) return null;
    const path = draw({...link,circularPathData:c});
    return {link,c,path,before:link.path,after:path};
  }
}

// A return from a middle column can share its destination with the
// enclosing bundle. Keep the two incoming groups contiguous, even when
// the middle column's own arrivals occupy a separate shelf run.
function packChainedReturns(links, gap, canMove, draw) {
  const sorted = links.slice().sort((a,b) => a.circularPathData.verticalFullExtent-b.circularPathData.verticalFullExtent);
  for (const outer of sorted) {
    const {source,target,circularPathData:c} = outer;
    if (!regular(outer) || source.column <= target.column) continue;

    const block = sorted.filter(l => regular(l) && l.circularPathData.verticalFullExtent > c.verticalFullExtent &&
      l.target.column >= target.column && l.source.column <= source.column &&
      l.circularPathData.verticalFullExtent < source.y0 &&
      l.source.column > l.target.column);
    const first = block[0];
    if (!first || first.source.column !== source.column || first.target.column <= target.column) continue;
    const middle = first.target.column;
    const local = block.filter(l => l.source.column === middle && l.target === target);
    const incoming = block.filter(l => l.source.column === source.column && l.target === first.target);
    if (!local.length || local.length+incoming.length !== block.length ||
        Math.abs(c.leftFullExtent+half(outer)+gap+half(local[0])-local[0].circularPathData.leftFullExtent)>epsilon) continue;
    let edge = c.verticalFullExtent+half(outer)+gap;
    const moves = [...local,...incoming].map(link => {
      const move = change(link,edge+half(link)-link.circularPathData.verticalFullExtent,'shelf',draw);
      edge += half(link)*2+gap;
      return move;
    });
    if (!moves.every(m => m && m.c.verticalFullExtent+half(m.link)+labelClearance <=
        Math.min(m.link.source.y0,m.link.target.y0)+epsilon)) continue;
    // Once past the middle column, rejoin the enclosing shelf. Offset
    // adjacent curves along x so they retain clearance on the slope.
    const drop = local.reduce((sum,l) => sum+2*half(l)+gap,0);
    const base = Math.max(...local.map(l => (l.circularPathData.rightShelfInnerExtent ?? l.circularPathData.rightInnerExtent)));
    const width = 2*drop;
    const initial = moves[local.length].c.verticalFullExtent;
    for (const move of moves.slice(local.length)) {
      const {link,c} = move;
      const start = base + (c.verticalFullExtent-initial)*0.5;
      const end = start+width;
      if (end > (c.rightShelfInnerExtent ?? c.rightInnerExtent)) continue;
      c.shelfTransition = {start,mid:start+width/2,end,y:c.verticalFullExtent};
      if (Number.isFinite(c.verticalBuffer)) c.verticalBuffer += drop;
      c.verticalFullExtent -= drop;
      c.verticalRightInnerExtent -= drop;
      move.path = move.after = draw({...link,circularPathData:c});
      move.before = link.path;
    }
    if (moves.slice(local.length).some(m => !m.c.shelfTransition) || !canMove(moves)) continue;
    for (const {link,c,path} of moves) Object.assign(link,{circularPathData:c,path});
  }
}

// Two isolated departures towards opposite shelves can inherit a common
// oversized radius. Keep their lane separation and shorten both turns
// together, leaving room beside the source labels.
function compactOppositeTurns(graph, gap, baseRadius, draw) {
  const columns = new Map();
  for (const link of graph.links) {
    if (!link.circular || link.isVirtual) continue;
    const column = link.source.column;
    if (!columns.has(column)) columns.set(column, []);
    columns.get(column).push(link);
  }
  const canMove = circularMoveGuard(graph);
  for (const links of columns.values()) {
    if (links.length !== 2 || side(links[0]) === side(links[1]) ||
        !links.every(l => regular(l) && l.source.column > l.target.column)) continue;
    const [inner,outer] = links.sort((a,b) => a.circularPathData.rightFullExtent-b.circularPathData.rightFullExtent);
    const a = inner.circularPathData, b = outer.circularPathData;
    const spacing = half(inner)+half(outer)+gap;
    if (Math.abs(b.rightFullExtent-a.rightFullExtent-spacing) > epsilon ||
        Math.abs(a.rightInnerExtent-b.rightInnerExtent) > epsilon ||
        !links.every(l => l.circularPathData.rightLargeArcRadius > 3*(baseRadius+half(l)))) continue;
    const moves = links.map(link => {
      const c = {...link.circularPathData};
      const r = baseRadius+Math.max(half(inner),half(outer))+(link === outer ? spacing : 0);
      const start = c.sourceX+labelClearance;
      const x = start+r;
      if (x >= c.rightFullExtent || start < (c.leftShelfInnerExtent ?? c.leftInnerExtent) ||
          side(link)*(c.verticalFullExtent-c.sourceY) < 2*r) return null;
      c.rightFullExtent = x;
      c.rightInnerExtent = c.rightShelfInnerExtent = c.rightDepartureInnerExtent = x-r;
      c.rightSmallArcRadius = c.rightLargeArcRadius = c.rightSourceLargeArcRadius = r;
      c.verticalRightInnerExtent = c.verticalFullExtent-side(link)*r;
      const path = draw({...link,circularPathData:c});
      return {link,c,path,before:link.path,after:path};
    });
    if (moves.every(Boolean) && canMove(moves))
      for (const {link,c,path} of moves) Object.assign(link,{path,circularPathData:c});
  }
}

// Packed shelves can still have different corner centres when the
// outer return has a longer departure buffer. Align the local turns
// as one group so closing a lane doesn't open another one inside it.
function alignPackedDepartures(graph, gap, draw) {
  const sources = new Map();
  for (const link of graph.links) {
    if (!regular(link) || side(link) > 0) continue;
    if (!sources.has(link.source)) sources.set(link.source, []);
    sources.get(link.source).push(link);
  }
  const canMove = circularMoveGuard(graph);
  for (const [source,links] of sources) {
    if (links.length < 2) continue;
    links.sort((a,b) => a.circularPathData.verticalFullExtent-b.circularPathData.verticalFullExtent);
    for (let i=0; i<links.length-1; i++) {
      const outer = links[i], a = outer.circularPathData;
      const start = a.rightDepartureInnerExtent ?? a.rightInnerExtent;
      const tangent = a.rightShelfInnerExtent ?? a.rightInnerExtent;
      if (outer.target.column >= source.column || start <= tangent+epsilon) continue;
      const moves = [];
      let x = a.rightFullExtent;
      for (let j=i+1; j<links.length; j++) {
        const link = links[j], prev = links[j-1], c = {...link.circularPathData};
        const spacing = half(link)+half(prev)+gap;
        if (link.target.column !== source.column ||
            Math.abs(c.verticalFullExtent-prev.circularPathData.verticalFullExtent-spacing)>epsilon) break;
        x -= spacing;
        if (x <= c.rightFullExtent+epsilon || x-start <= half(link)) break;
        c.rightFullExtent = x;
        c.rightShelfInnerExtent = tangent;
        c.rightLargeArcRadius = x-tangent;
        c.verticalRightInnerExtent = c.verticalFullExtent+c.rightLargeArcRadius;
        c.rightDepartureInnerExtent = start;
        c.rightSourceLargeArcRadius = x-start;
        c.rightSmallArcRadius = c.sourceY-(a.sourceY-a.rightSmallArcRadius);
        if (c.rightSmallArcRadius <= half(link) ||
            c.sourceY-c.rightSmallArcRadius < c.verticalRightInnerExtent) break;
        const path = draw({...link,circularPathData:c});
        moves.push({link,c,path,before:link.path,after:path});
      }
      if (moves.length && canMove(moves))
        for (const {link,c,path} of moves) Object.assign(link,{path,circularPathData:c});
    }
  }
}

// Use the innermost exterior lane around a target loop when a reciprocal
// pair would otherwise send the descending return around the entire stack.
function hugTargetLoop(link, links, nodes, gap, draw) {
  if (side(link) < 0 || link.source.y1 >= link.target.y0 ||
      !links.some(l => l.source === link.target && l.target === link.source)) return;
  const loops = links.filter(l => l.source === link.target && l.target === link.target && side(l)>0);
  if (loops.length !== 1 || !ordinaryTurns(loops[0])) return;
  const loop = loops[0], b = loop.circularPathData, a = link.circularPathData;
  const offset = half(loop)+half(link)+gap;
  const left = b.leftFullExtent-offset, right = b.rightFullExtent+offset;
  const lr = b.leftInnerExtent-left, rr = right-b.rightInnerExtent;
  const y = b.verticalFullExtent+offset;
  if (a.targetY+half(link)>b.targetY-half(loop)+epsilon ||
      a.rightLargeArcRadius < 2*rr || y-half(link)<link.target.y1 ||
      nodes.some(n => !n.virtual && n !== link.source && n !== link.target &&
        n.x1>left-half(link) && n.x0<right+half(link) && n.y1>a.sourceY && n.y0<y+half(link)) ||
      y >= a.verticalFullExtent || right >= a.rightFullExtent ||
      y < Math.max(a.targetY+2*lr,a.sourceY+2*rr) ||
      b.rightInnerExtent<a.sourceX || b.leftInnerExtent>a.targetX) return;
  const c = {...a, leftFullExtent:left, rightFullExtent:right,
    leftInnerExtent:b.leftInnerExtent, rightInnerExtent:b.rightInnerExtent,
    leftLargeArcRadius:lr, leftSmallArcRadius:lr, rightLargeArcRadius:rr, rightSmallArcRadius:rr,
    verticalFullExtent:y, verticalRightInnerExtent:y-rr, verticalLeftInnerExtent:y-lr};
  for (const key of ['rightDepartureInnerExtent','rightSourceLargeArcRadius','rightShelfInnerExtent'])
    delete c[key];
  if (Number.isFinite(c.verticalBuffer)) c.verticalBuffer += y-a.verticalFullExtent;
  link.circularPathData = c;
  link.path = draw(link);
  separateLoopArrivals(link, links, gap, draw);
}

// An exterior return around a loop can have almost no straight leg.
// Reserve the full height of its turns before placing enclosing arrivals.
function separateLoopArrivals(inner, links, gap, draw) {
  const a = inner.circularPathData;
  const outer = links.filter(l => l !== inner && !l.circularPathData.localForwardRadius &&
    !l.circularPathData.sourcePortWrap && l.source.column === inner.source.column &&
    l.target.column === inner.target.column && side(l) > 0 && l.target !== l.source &&
    l.circularPathData.targetY < a.targetY && l.circularPathData.verticalFullExtent > a.verticalFullExtent)
    .sort((u,v)=>u.circularPathData.verticalFullExtent-v.circularPathData.verticalFullExtent);
  let shifted = false;
  let edge = a.leftFullExtent-half(inner)-gap;
  for (const link of outer) {
    const b = link.circularPathData;
    const shift = b.leftFullExtent + half(link) - edge;
    if (shift > 1e-6) {
      const c = {...b,leftFullExtent:b.leftFullExtent-shift,
        leftLargeArcRadius:b.leftLargeArcRadius+shift,leftSmallArcRadius:b.leftSmallArcRadius+shift,
        verticalLeftInnerExtent:b.verticalLeftInnerExtent-shift};
      if (b.leftShelfArcRadius) {
        c.leftShelfArcRadius = b.leftShelfArcRadius+shift;
        c.leftShelfVerticalRadius = (b.leftShelfVerticalRadius ?? b.leftShelfArcRadius)+shift;
      }
      if (c.targetY+c.leftSmallArcRadius > c.verticalLeftInnerExtent) return;
      shifted = true;
      link.circularPathData = c;
      link.path = draw(link);
    }
    edge = link.circularPathData.leftFullExtent-half(link)-gap;
  }
  if (!shifted) return;
  // Turn the opposite arrivals across the bundle instead of sharing
  // its vertical track. Keep their existing bend radii.
  for (const link of links) {
    if (!regular(link) || side(link)>0 || link.target !== inner.target ||
        link.source.column !== inner.source.column || link.source.y1 >= inner.source.y0) continue;
    const b = link.circularPathData;
    const delta = edge-half(link)-b.leftFullExtent;
    if (delta >= 0) {
      edge = b.leftFullExtent-half(link)-gap;
      continue;
    }
    const move = change(link,delta,'left',draw);
    if (move) {
      Object.assign(link,{circularPathData:move.c,path:move.path});
      edge = move.c.leftFullExtent-half(link)-gap;
    }
  }
}

// A descending lane pushed past a longer return now crosses it twice.
// Fit it around the source loop and move the packed departures together.
function nestLoopDepartures(graph, local, links, gap, draw) {
  const canMove = circularMoveGuard(graph);
  for (const link of local) {
    if (side(link) < 0 || link.source.y1 >= link.target.y0) continue;
    const a = link.circularPathData;
    const loop = links.find(l => l.source === link.source && l.target === l.source &&
      side(l) > 0 && ordinaryTurns(l));
    if (!loop) continue;
    const b = loop.circularPathData;
    const x = b.rightFullExtent + half(loop) + half(link) + gap;
    const tangent = b.rightDepartureInnerExtent ?? b.rightInnerExtent;
    if (x >= a.rightFullExtent || tangent < a.sourceX ||
        a.verticalFullExtent-a.sourceY < 2*(x-tangent)) continue;
    const bundle = links.filter(l => regular(l) && side(l)>0 &&
      l.source.column === link.source.column && l.target.column < link.target.column &&
      l.circularPathData.verticalFullExtent > a.verticalFullExtent &&
      intervalsOverlap(span(link,'right'),span(l,'right')) > 0)
      .sort((u,v)=>u.circularPathData.rightFullExtent-v.circularPathData.rightFullExtent);
    const outer = bundle.find(l => l.source === link.source && l.circularPathData.sourceY < a.sourceY &&
      l.circularPathData.rightFullExtent < a.rightFullExtent);
    if (!outer) continue;
    const first = bundle[0];
    const shift = x+half(link)+half(first)+gap-first.circularPathData.rightFullExtent;
    if (shift <= epsilon) continue;
    function turn(l, axis, c) {
      const r = axis-tangent;
      c.rightFullExtent = axis;
      c.rightDepartureInnerExtent = tangent;
      c.rightSmallArcRadius = c.rightSourceLargeArcRadius = r;
      if (l === link) {
        c.rightInnerExtent = c.rightShelfInnerExtent = tangent;
        c.rightLargeArcRadius = r;
        c.verticalRightInnerExtent = c.verticalFullExtent-r;
      }
      if (r <= half(l) || c.sourceY+r > c.verticalRightInnerExtent) return null;
      const path = draw({...l,circularPathData:c});
      return {link:l,c,path,before:l.path,after:path};
    }
    const moves = [turn(link,x,{...a})];
    for (const l of bundle) {
      const move = change(l,shift,'right',draw);
      moves.push(move && l === outer ? turn(l,move.c.rightFullExtent,move.c) : move);
      if (l === outer) break;
    }
    if (moves.every(Boolean) && canMove(moves))
      for (const {link,c,path} of moves) Object.assign(link,{circularPathData:c,path});
  }
}
