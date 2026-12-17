import {copyChartText, chartElementText} from "./chartClipboard.js";
import {displayCommentHighlights, clearChartSelection} from "./displayCommentHighlights.js";
import {linkLabelSelection, selectCommentText} from "./linkLabelSelection.js";
import {prepareReturnSourceCorridors} from "./returnSourceCorridors.js";
import { find } from "./find.js";
//import { constant } from './constant.js';
import {group, groups, sum, mean, min, max, select, range, scaleLinear, linkHorizontal} from "d3";
import { findCircuits } from "./networks/elementaryCircuits.js";
import {
  getNodeID,
  value,
  numberOfNonSelfLinkingCycles,
  linkTargetCenter,
  linkSourceCenter,
  nodeCenter,
  getSelfLinksHeight,
} from "./nodeAttributes.js";
import { selfLinking } from "./linkAttributes.js";
import { left, right, center, justify } from "./align.js";
import { clone } from "./clone.js"; //https://github.com/pvorb/clone
import {
  ascendingBreadth,
  ascendingTargetBreadth,
  ascendingSourceBreadth,
  sortSourceLinks,
  sortTargetLinks,
} from "./sortGraph.js";
import { addCircularPathData, compactRenderedShelves } from "./circularPath.js";
import { adjustSankeySize } from "./adjustSankeySize.js";
import { adjustGraphExtents } from "./adjustGraphExtents.js";

//internal functions

export function _nodeLabelLines(value) {
  const label = value == null ? "" : String(value);
  const breakIndex = label.indexOf("--");
  if (breakIndex === -1) return [label];
  return [
    label.slice(0, breakIndex),
    label.slice(breakIndex + 2),
  ];
}

// Link label helpers (pure; used for hover-mode label text decisions)
function _sameNodeForLabels(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  // Fallback: compare by stable fields when links/nodes are cloned.
  if (a.index !== undefined && b.index !== undefined && a.index === b.index) return true;
  if (a.name !== undefined && b.name !== undefined && a.name === b.name) return true;
  return false;
}

function _isSelfLinkForLabels(d) {
  return (d && d.source && d.target) && ((d.source === d.target) || (d.source.name === d.target.name));
}

function _isBacklinkForLabels(d) {
  return !_isSelfLinkForLabels(d) && (d && d.source && d.target) && ((d.source.column || 0) > (d.target.column || 0));
}

// Exported for tests/debugging: resolve label Y for self-loop labels.
// By default we keep the label inside the loop; when the loop is too narrow and the label
// would overlap the node title, we place it just outside the loop on the "outer" side.
export function _selfLoopLabelAnchorY(d) {
  if (!d || !(d.circular && d.circularPathData) || !_isSelfLinkForLabels(d)) return 0;
  const c = d.circularPathData;
  const sourceY = c.sourceY;
  const vfe = c.verticalFullExtent;
  if (!Number.isFinite(sourceY) || !Number.isFinite(vfe)) return 0;

  // Default: center in the loop rectangle.
  let yMid = (sourceY + vfe) / 2;

  // Detect overlap with the node title band (text drawn at y0 - 8).
  const loopMinX = c.leftFullExtent;
  const loopMaxX = c.rightFullExtent;
  const loopW = Number.isFinite(loopMinX) && Number.isFinite(loopMaxX) ? Math.abs(loopMaxX - loopMinX) : 0;
  const nodeCenterX = (d.source?.x0 + d.source?.x1) / 2;
  const nodeLabelY = (d.source?.y0 ?? 0) - 8;

  const name = String(d.source && d.source.name !== undefined ? d.source.name : "");
  const percent = String(d.value) + "%";
  const nameHalfW = (name.length * 6) / 2;
  const percentHalfW = (percent.length * 6) / 2;
  const pad = 6;

  const xMid = (loopMinX + loopMaxX) / 2;
  const nearSameY = Math.abs(yMid - nodeLabelY) < 14;
  const overlapX = Math.abs(xMid - nodeCenterX) < (nameHalfW + percentHalfW + pad);
  const needsAvoid = nearSameY && overlapX;

  const hasRoomToShiftX = loopW >= (nameHalfW + percentHalfW + pad) * 2 + 8;

  if (needsAvoid && !hasRoomToShiftX) {
    // Not enough room inside the loop -> move the percent outside the loop on the outer side.
    const halfW = Math.max(1, d.width || 0) / 2;
    const offset = 10 + halfW;
    if (d.circularLinkType === "top") {
      // A nested loop can have a return shelf directly above its stroke.
      // Keep the outside percentage clear of the entire packed run.
      let y = vfe - offset;
      const shelves = (d.target.targetLinks || []).filter(l => l !== d &&
        l.circularLinkType === "top" && l.circularPathData && !l.isVirtual)
        .map(l => ({
          y: l.circularPathData.shelfTransition?.y ?? l.circularPathData.verticalFullExtent,
          half: Math.max(1, l.width || 0) / 2
        })).sort((a,b) => b.y - a.y);
      for (const shelf of shelves) {
        if (Math.abs(shelf.y - y) < shelf.half + 8) y = shelf.y - shelf.half - 10;
      }
      return Math.max(0, y);
    }
    return vfe + offset;
  }

  // Otherwise keep it inside but avoid the title band (existing behavior).
  if (needsAvoid) {
    const textH = 10;
    const padY = 4;
    const forbidMin = nodeLabelY - textH / 2 - padY;
    const forbidMax = nodeLabelY + textH / 2 + padY;
    if (yMid >= forbidMin && yMid <= forbidMax) {
      if (d.circularLinkType === "top") yMid = forbidMin - (textH / 2);
      else yMid = forbidMax + (textH / 2);
    }
    const vMin = Math.min(sourceY, vfe) + 6;
    const vMax = Math.max(sourceY, vfe) - 6;
    yMid = Math.min(vMax, Math.max(vMin, yMid));
  }

  return yMid;
}

// Exported for tests/debugging (does not affect rendering unless used by draw()).
export function _linkLabelText(d, position, mode, hoveredNode) {
  // position: "source" | "target" | "self"
  // mode: "link" | "node"
  const isSelf = _isSelfLinkForLabels(d);
  if (position === "self") return isSelf ? (d.value + "%") : "";
  if (isSelf) return "";

  if (mode === "node") {
    // Node hover: show value at the *other* end of the link:
    // - if hovered node is target => show at source end (neighbor)
    // - if hovered node is source => show at target end (neighbor)
    if (!hoveredNode) return "";
    const hoveredIsTarget = _sameNodeForLabels(hoveredNode, d.target);
    const hoveredIsSource = _sameNodeForLabels(hoveredNode, d.source);
    if (hoveredIsTarget) return position === "source" ? (d.value + "%") : "";
    if (hoveredIsSource) return position === "target" ? (d.value + "%") : "";
    return "";
  }

  // Link hover (default): backlinks at source, forward at target.
  const isBack = _isBacklinkForLabels(d);
  if (position === "source") return isBack ? (d.value + "%") : "";
  if (position === "target") return isBack ? "" : (d.value + "%");
  return "";
}

// Exported for tests/debugging: resolve label anchor X for source/target labels.
// Handles "replaced" links that may not have live node coordinates on d.source/d.target,
// but do have stitched coordinates on d.x0/d.x1.
export function _linkLabelAnchorX(d, whichEnd) {
  // whichEnd: "source" | "target"
  if (!d) return 0;
  if (d.circular && d.circularPathData) {
    return whichEnd === "source"
      ? (d.circularPathData.sourceX + 2)
      : (d.circularPathData.targetX - 2);
  }

  if (whichEnd === "source") {
    const sx =
      (d.source && Number.isFinite(d.source.x1) ? d.source.x1 : NaN);
    if (Number.isFinite(sx)) return sx + 2;
    if (Number.isFinite(d.x0)) return d.x0 + 2;
    return 0;
  }

  const tx =
    (d.target && Number.isFinite(d.target.x0) ? d.target.x0 : NaN);
  if (Number.isFinite(tx)) return tx - 2;
  if (Number.isFinite(d.x1)) return d.x1 - 2;
  return 0;
}

// Exported for tests/debugging: resolve label anchor Y for source/target labels.
// placement: "below" (default) | "above"
export function _linkLabelAnchorY(d, whichEnd, placement = "below") {
  if (!d) return 0;
  const halfW = Math.max(1, d.width || 0) / 2;

  let endY = 0;
  if (d.circular && d.circularPathData) {
    endY = whichEnd === "source" ? d.circularPathData.sourceY : d.circularPathData.targetY;
  } else if (whichEnd === "source") {
    endY = Number.isFinite(d.y0) ? d.y0 : 0;
  } else {
    if (Number.isFinite(d.y1)) endY = d.y1;
    else if (d.target && Number.isFinite(d.target.y0) && Number.isFinite(d.target.y1)) endY = d.target.y0 + (d.target.y1 - d.target.y0) / 2;
    else endY = 0;
  }

  // Keep the existing visual style: "below" puts text under the stroke, "above" puts it above.
  if (placement === "above") return endY - halfW - 4;
  return endY + halfW + 12;
}

const _typeof =
  typeof Symbol === "function" && typeof Symbol.iterator === "symbol"
    ? function (obj) {
        return typeof obj;
      }
    : function (obj) {
        return obj &&
          typeof Symbol === "function" &&
          obj.constructor === Symbol &&
          obj !== Symbol.prototype
          ? "symbol"
          : typeof obj;
      };

function createMap(arr, id) {
  let m = new Map();

  let nodeByIDGroup = group(arr, id);
  nodeByIDGroup.forEach(function (value, key) {
    m.set(key, value[0]);
  });

  return m;
}

function computeNodeLinks(inputGraph, id) {
  let graph = inputGraph;

  graph.nodes.forEach(function (node, i) {
    node.index = i;
    node.sourceLinks = [];
    node.targetLinks = [];
  });

  let nodeByID = createMap(graph.nodes, id);

  graph.links.forEach(function (link, i) {
    link.index = i;
    var source = link.source;
    var target = link.target;
    if (
      (typeof source === "undefined" ? "undefined" : _typeof(source)) !==
      "object"
    ) {
      source = link.source = find(nodeByID, source);
    }
    if (
      (typeof target === "undefined" ? "undefined" : _typeof(target)) !==
      "object"
    ) {
      target = link.target = find(nodeByID, target);
    }
    source.sourceLinks.push(link);
    target.targetLinks.push(link);
  });
  return graph;
}

function identifyCircles(inputGraph, sortNodes) {
  let graph = inputGraph;

  var circularLinkID = 0;
  if (sortNodes === null || sortNodes(graph.nodes[0]) === undefined) {
    // Building adjacency graph
    var adjList = [];
    for (var i = 0; i < graph.links.length; i++) {
      var link = graph.links[i];
      var source = link.source.index;
      var target = link.target.index;
      if (!adjList[source]) adjList[source] = [];
      if (!adjList[target]) adjList[target] = [];

      // Add links if not already in set
      if (adjList[source].indexOf(target) === -1) adjList[source].push(target);
    }

    // Find all elementary circuits
    let cycles = findCircuits(adjList);

    // Sort by circuits length
    cycles.sort(function (a, b) {
      return a.length - b.length;
    });

    let circularLinks = {};
    for (i = 0; i < cycles.length; i++) {
      var cycle = cycles[i];
      var last = cycle.slice(-2);
      if (!circularLinks[last[0]]) circularLinks[last[0]] = {};
      circularLinks[last[0]][last[1]] = true;
    }

    graph.links.forEach(function (link) {
      var target = link.target.index;
      var source = link.source.index;
      // If self-linking or a back-edge
      if (
        target === source ||
        (circularLinks[source] && circularLinks[source][target])
      ) {
        link.circular = true;
        link.circularLinkID = circularLinkID;
        circularLinkID = circularLinkID + 1;
      } else {
        link.circular = false;
      }
    });
  } else {
    graph.links.forEach(function (link) {
      //if (link.source[sortNodes] < link.target[sortNodes]) {
      if (sortNodes(link.source) < sortNodes(link.target)) {
        link.circular = false;
      } else {
        link.circular = true;
        link.circularLinkID = circularLinkID;
        circularLinkID = circularLinkID + 1;
      }
    });
  }

  return graph;
}

// Assign a circular link type (top or bottom), based on:
// - if the source/target node already has circular links, then use the same type
// - if not, choose the type with fewer links
export function scoreCircularRouteCost(components) {
  return (
    components.distance +
    6 * components.columnLoad +
    6 * components.totalLoad +
    4 * components.direction +
    0.05 * components.nodeHint +
    0.35 * components.crossings
  );
}

export function circularRouteDistanceWeight(span) {
  return span === 1 ? 1.8 : 1;
}

function selectCircularLinkTypes(
  inputGraph,
  id,
  circularGap,
  useCostBasedRouting
) {
  let graph = inputGraph;

  // Optional debug: keep a per-link trace of circularLinkType changes across passes.
  function trace(link, stage) {
    if (!link || !link._debugCircular) return;
    if (!link._debugTypeTrace) link._debugTypeTrace = [];
    link._debugTypeTrace.push({
      stage: stage,
      circularLinkType: link.circularLinkType,
      forced: link._forcedCircularLinkType,
      src: link.source && link.source.name,
      tgt: link.target && link.target.name,
    });
  }

  // Reset any per-run forced routing hints
  graph.links.forEach(function (l) {
    if (l && l._forcedCircularLinkType) delete l._forcedCircularLinkType;
    if (l) delete l._targetOrderRerouted;
  });

  let numberOfTops = 0;
  let numberOfBottoms = 0;
  graph.links.forEach(function (link) {
    if (link.circular) {
      // if either souce or target has type already use that
      if (link.source.circularLinkType || link.target.circularLinkType) {
        // default to source type if available
        link.circularLinkType = link.source.circularLinkType
          ? link.source.circularLinkType
          : link.target.circularLinkType;
      } else {
        link.circularLinkType =
          numberOfTops < numberOfBottoms ? "top" : "bottom";
      }
      trace(link, "init/balanced-or-node-hint");

      if (link.circularLinkType == "top") {
        numberOfTops = numberOfTops + 1;
      } else {
        numberOfBottoms = numberOfBottoms + 1;
      }

      graph.nodes.forEach(function (node) {
        if (
          getNodeID(node, id) == getNodeID(link.source, id) ||
          getNodeID(node, id) == getNodeID(link.target, id)
        ) {
          node.circularLinkType = link.circularLinkType;
        }
      });
    }
  });

  // First pass: determine types for non-self circular links based on vertical positions
  graph.links.forEach(function (link) {
    if (link.circular && !selfLinking(link, id)) {
      var sourceCenter = (link.source.y0 + link.source.y1) / 2;
      var targetCenter = (link.target.y0 + link.target.y1) / 2;
      
      // Check if this is a forward circular link (goes left to right but is part of cycle)
      var isForwardCircular = link.target.column > link.source.column;
      
      if (isForwardCircular) {
        // Forward circular links: route above the main flow to avoid crossing
        if (targetCenter >= sourceCenter) {
          link.circularLinkType = "top";
        } else {
          link.circularLinkType = "bottom";
        }
        trace(link, "pass1/forward-by-vertical");

        // Narrow override: forward span=1 circulars whose target is ABOVE their source can often route
        // cleanly via BOTTOM when the source node is already at/near the diagram bottom.
        // Without forcing, the later source-column consistency pass may flip them to TOP.
        // This is exactly the `autosearch→search ●` case in `test-debug.html`.
        var spanF = Math.abs((link.source.column || 0) - (link.target.column || 0));
        if (spanF === 1 && targetCenter < sourceCenter && link.circularLinkType === "bottom") {
          var srcHf = (link.source.y1 - link.source.y0) || 0;
          var tgtHf = (link.target.y1 - link.target.y0) || 0;
          var localThresholdF = Math.max(srcHf, tgtHf);

          // Use the SOURCE COLUMN bottom (not the whole-diagram bottom).
          // Using the global bottom can misclassify the link when other columns extend lower.
          var colBottomF = -Infinity;
          if (graph && Array.isArray(graph.nodes)) {
            for (var fbi = 0; fbi < graph.nodes.length; fbi++) {
              var nn = graph.nodes[fbi];
              if (!nn || nn.column !== link.source.column) continue;
              var ny1f = typeof nn.y1 === "number" ? nn.y1 : -Infinity;
              if (ny1f > colBottomF) colBottomF = ny1f;
            }
          }
          if (!isFinite(colBottomF)) colBottomF = link.source.y1;

          var nearBottomF =
            link.source && typeof link.source.y1 === "number"
              ? (colBottomF - link.source.y1) < Math.max(60, localThresholdF * 0.75)
              : false;

          if (nearBottomF) {
            link._forcedCircularLinkType = "bottom";
            trace(link, "pass1/forward-local-near-bottom/force-bottom");
          }
        }
      } else {
        // Backward circular links: route towards target
        // Prefer geometric consistency but allow balancing if not extreme
        // Only force type if target is significantly vertically separated
        var verticalDiff = targetCenter - sourceCenter;
        var totalHeight = graph.y1 - graph.y0;
        
        // If separation is > 30% of chart height, force geometry
        if (Math.abs(verticalDiff) > totalHeight * 0.3) {
           if (verticalDiff < 0) { // Target above source
             link.circularLinkType = "top";
           } else {
             link.circularLinkType = "bottom";
           }
           trace(link, "pass1/backward-extreme-vertical");
        }
        // Otherwise keep the balanced assignment (from lines 170-172)
      }
    }
  });

  // Local-backlink heuristic:
  // For very local backward links (span=1), routing them BELOW usually reduces crossings
  // because they sit under the dense TOP bundles. This matches the UX expectation for
  // "between two adjacent columns" backlinks.
  // EXCEPTION: If target is significantly ABOVE source, route TOP (more natural path).
  // Narrow refinement: if the SOURCE is already very close to the diagram bottom,
  // allow BOTTOM even when the target is above (it can be both shorter and visually clean),
  // e.g. `autosearch→search ●` in `test-debug.html`.
  graph.links.forEach(function (link) {
    if (!link.circular || selfLinking(link, id)) return;
    if (link._forcedCircularLinkType) return;
    if (!link.source || !link.target) return;

    var span = Math.abs((link.source.column || 0) - (link.target.column || 0));
    var isBackward = (link.target.column || 0) < (link.source.column || 0);
    if (!(isBackward && span === 1)) return;

    var sourceCenter = (link.source.y0 + link.source.y1) / 2;
    var targetCenter = (link.target.y0 + link.target.y1) / 2;
    var srcH = (link.source.y1 - link.source.y0) || 0;
    var tgtH = (link.target.y1 - link.target.y0) || 0;
    var localThreshold = Math.max(srcH, tgtH); // "nearby" in the same band of the diagram

    // Default for span=1 backward links: TOP when the source and target are
    // roughly at the same level (or target is above). BOTTOM only when the
    // target is dramatically lower — a full half-node-height below the source.
    var verticalDiff = sourceCenter - targetCenter; // positive when target is above
    var targetSignificantlyAbove = verticalDiff > localThreshold * (-0.5);

    var nearBottom = false;
    var _dbgColBottom = undefined;
    if (link.source && typeof link.source.y1 === "number") {
      var colBottom = -Infinity;
      if (graph && Array.isArray(graph.nodes)) {
        for (var bi = 0; bi < graph.nodes.length; bi++) {
          var nn = graph.nodes[bi];
          if (!nn || nn.column !== link.source.column) continue;
          var ny1 = typeof nn.y1 === "number" ? nn.y1 : -Infinity;
          if (ny1 > colBottom) colBottom = ny1;
        }
      }
      if (!isFinite(colBottom)) colBottom = link.source.y1;

      nearBottom = (colBottom - link.source.y1) < Math.max(60, localThreshold * 0.75);
      _dbgColBottom = colBottom;
    }

    var nearTop = false;
    var _dbgColTop = undefined;
    if (link.source && typeof link.source.y0 === "number") {
      var colTop = Infinity;
      if (graph && Array.isArray(graph.nodes)) {
        for (var ti = 0; ti < graph.nodes.length; ti++) {
          var nnt = graph.nodes[ti];
          if (!nnt || nnt.column !== link.source.column) continue;
          var ny0t = typeof nnt.y0 === "number" ? nnt.y0 : Infinity;
          if (ny0t < colTop) colTop = ny0t;
        }
      }
      if (!isFinite(colTop)) colTop = link.source.y0;
      nearTop = (link.source.y0 - colTop) < Math.max(60, localThreshold * 0.75);
      _dbgColTop = colTop;
    }

    var effectiveNearBottom = nearBottom && !nearTop;

    if (link._debugCircular) {
      if (!link._debugTypeTrace) link._debugTypeTrace = [];
      link._debugTypeTrace.push({
        stage: "pass2/local-backlink/decision",
        isBackward: isBackward,
        span: span,
        verticalDiff: verticalDiff,
        localThreshold: localThreshold,
        targetSignificantlyAbove: targetSignificantlyAbove,
        colBottom: _dbgColBottom,
        colTop: _dbgColTop,
        sourceY1: link.source && link.source.y1,
        nearBottom: nearBottom,
        nearTop: nearTop,
        effectiveNearBottom: effectiveNearBottom,
      });
    }

    var tgtVSort = link.target && typeof link.target.verticalSort === 'number' ? link.target.verticalSort : null;
    var srcVSort = link.source && typeof link.source.verticalSort === 'number' ? link.source.verticalSort : null;
    var userPlacedTargetAbove = (tgtVSort !== null && srcVSort !== null && tgtVSort < srcVSort);
    var userPlacedTargetBelow = (tgtVSort !== null && srcVSort !== null && tgtVSort > srcVSort);

    if (userPlacedTargetAbove || (targetSignificantlyAbove && !effectiveNearBottom)) {
      link.circularLinkType = "top";
      link._forcedCircularLinkType = "top";
      trace(link, "pass2/local-backlink/force-top");
    } else if (userPlacedTargetBelow || !targetSignificantlyAbove) {
      link.circularLinkType = "bottom";
      link._forcedCircularLinkType = "bottom";
      trace(link, "pass2/local-backlink/force-bottom");
    } else {
      link.circularLinkType = "bottom";
      link._forcedCircularLinkType = "bottom";
      trace(link, "pass2/local-backlink/force-bottom");
    }
  });

  // Consistency pass: prevent X-crossings for links leaving the same column
  // If a link from a lower node goes Top, and a link from an upper node goes Bottom, they cross.
  // We should swap them or force them to be consistent.
  var linksByColumn = groups(graph.links.filter(l => l.circular && !selfLinking(l, id)), l => l.source.column);
  
  linksByColumn.forEach(([col, links]) => {
    // Sort links by source Y (top to bottom)
    links.sort((a, b) => ((a.source.y0 + a.source.y1)/2) - ((b.source.y0 + b.source.y1)/2));
    
    // We want to avoid the pattern: [Bottom, ..., Top]
    // Because Bottom means "goes down" (from upper node), Top means "goes up" (from lower node).
    // Actually, Bottom means "route below", Top means "route above".
    // Upper node (small Y) -> Bottom (goes down).
    // Lower node (large Y) -> Top (goes up).
    // This is the X-crossing.
    
    // So if we see a Bottom link followed by a Top link, we have a problem.
    // We should enforce a transition point: Top links then Bottom links (or all Top, or all Bottom).
    // Wait. Top links go UP. Bottom links go DOWN.
    // Upper nodes should go Top (up). Lower nodes should go Bottom (down).
    // This maximizes separation.
    
    // Current heuristic: Target < Source => Top.
    // If Target is above, go Top.
    
    // Let's just fix the specific conflict if found.
    // Find last Bottom link index and first Top link index.
    // If first Top > last Bottom (indices in sorted array), we are fine (Top ... Bottom).
    // No, wait.
    // Top links (go up) should be from UPPER nodes?
    // If Upper node goes Top (up), it clears the space.
    // If Lower node goes Bottom (down), it clears the space.
    // So we want [Top, Top, ..., Bottom, Bottom].
    
    // If we have [Bottom, Top], then Upper node goes Bottom (down), Lower node goes Top (up). CROSSING!
    
    // So we iterate and check for Bottom followed by Top.
    var lastBottomIndex = -1;
    links.forEach((l, i) => {
      if (l.circularLinkType === "bottom") lastBottomIndex = i;
    });
    
    var firstTopAfterBottom = -1;
    if (lastBottomIndex !== -1) {
      for (var i = lastBottomIndex + 1; i < links.length; i++) {
        if (links[i].circularLinkType === "top") {
          firstTopAfterBottom = i;
          break;
        }
      }
    }
    
    if (firstTopAfterBottom !== -1) {
      // We found a Bottom link (from upper node) followed by a Top link (from lower node).
      // This causes a crossing.
      // We need to resolve this.
      // Strategy: Force the "Bottom" link to be "Top" (if target is high) or "Top" link to be "Bottom" (if target is low).
      // Or just flip one of them to match the other?
      
      // Let's force all links in the "crossing zone" to be the same type?
      // Or simply: If we have this pattern, flip the Bottom one to Top?
      // Upper node going Bottom is usually worse than Upper node going Top (unless target is REALLY low).
      
      // Let's try to flip the Bottom link to Top.
      // Link at lastBottomIndex is "bottom". Flip to "top".
      // But verify if that makes sense.
      // If we flip it, we might create other issues?
      // Assuming "Top" is generally safe for links going to higher targets.
      
      // In our specific case: Link 25 (Upper) is Bottom. Link 2 (Lower) is Top.
      // We want Link 25 to be Top.
      
      var badBottomLink = links[lastBottomIndex];
      // Respect explicit routing decisions (e.g. headroom balancing below)
      if (badBottomLink && badBottomLink._forcedCircularLinkType) {
        return;
      }
      // Only flip if target is actually above source (geometry supports Top)
      var srcY = (badBottomLink.source.y0 + badBottomLink.source.y1) / 2;
      var tgtY = (badBottomLink.target.y0 + badBottomLink.target.y1) / 2;
      
      if (tgtY < srcY) {
         badBottomLink.circularLinkType = "top";
         // IMPORTANT: mark as forced so later consistency passes don't silently revert it.
         badBottomLink._forcedCircularLinkType = "top";
         trace(badBottomLink, "pass3/resolve-crossing/force-top");
      }
    }
  });

  // Local relief pass (conservative):
  // If a target node has a very large TOP bundle, allow moving AT MOST ONE *distant* backlink
  // (large span) to BOTTOM. This makes the bundle "wrap" (outer/distant goes lower) and
  // reduces crossings in dense areas, without splitting many links across both sides.
  var nonSelfCircular = graph.links.filter((l) => l.circular && !selfLinking(l, id));
  var linksByTarget = groups(nonSelfCircular, (l) => getNodeID(l.target, id));

  linksByTarget.forEach(([targetId, linksToTarget]) => {
    if (!linksToTarget || linksToTarget.length < 2) return;
    var topLinks = linksToTarget.filter((l) => l.circularLinkType === "top");
    var bottomLinks = linksToTarget.filter((l) => l.circularLinkType === "bottom");

    // Already has bottom links -> don't add more (avoid both-sides-from-far effect)
    if (bottomLinks.length > 0) return;

    // Only if target is really congested on top
    if (topLinks.length < 8) return;

    // Prefer the most distant backlink(s) first. We only move ONE to avoid the
    // "distant links from both sides" look.
    var candidates = topLinks.filter((l) => {
      var isBackward = (l.target.column || 0) <= (l.source.column || 0);
      return isBackward;
    });
    if (candidates.length === 0) return;

    candidates.sort((a, b) => {
      var as = Math.abs((a.source.column || 0) - (a.target.column || 0));
      var bs = Math.abs((b.source.column || 0) - (b.target.column || 0));
      if (as !== bs) return bs - as; // longest first
      var aw = a.width || 0;
      var bw = b.width || 0;
      return bw - aw; // thicker first as tie-break
    });

    var chosen = candidates[0];
    chosen.circularLinkType = "bottom";
    chosen._forcedCircularLinkType = "bottom";
  });

  // Column→Target consistency for backlinks:
  // For backlinks coming FROM the same source column INTO the same target node,
  // route them all on the SAME side (top/bottom). Mixing sides within the same
  // (source column, target) bundle creates confusing near-node weaving.
  //
  // We pick the side by weighted majority (link.value) of the current assignment,
  // while respecting any explicit _forcedCircularLinkType decisions.
  var nonSelfBacklinks = graph.links.filter(function (l) {
    if (!l || !l.circular) return false;
    if (selfLinking(l, id)) return false;
    var sc = l.source && typeof l.source.column === "number" ? l.source.column : 0;
    var tc = l.target && typeof l.target.column === "number" ? l.target.column : 0;
    return tc < sc; // backlink
  });
  var backlinksByColTarget = groups(nonSelfBacklinks, function (l) {
    return String(l.source.column) + "|" + getNodeID(l.target, id);
  });

  backlinksByColTarget.forEach(function (pair) {
    var links = pair[1];
    if (!links || links.length < 2) return;

    // If there are forced types and they conflict, don't override.
    var forcedType = null;
    for (var i = 0; i < links.length; i++) {
      if (links[i] && links[i]._forcedCircularLinkType) {
        if (forcedType && forcedType !== links[i]._forcedCircularLinkType) return;
        forcedType = links[i]._forcedCircularLinkType;
      }
    }

    var preferred = forcedType;
    if (!preferred) {
      var topW = 0;
      var bottomW = 0;
      for (var j = 0; j < links.length; j++) {
        var l = links[j];
        var w = l && typeof l.value === "number" ? l.value : 0;
        if (l.circularLinkType === "top") topW += w;
        else bottomW += w;
      }
      preferred = topW >= bottomW ? "top" : "bottom";
    }

    for (var k = 0; k < links.length; k++) {
      if (!links[k] || links[k]._forcedCircularLinkType) continue;
      links[k].circularLinkType = preferred;
    }
  });

  // Cost-based routing for backward circular links. The earlier passes provide
  // a stable seed, then this optimizer is authoritative for every bundle that
  // does not have an explicit input-level override.
  (function optimizeBacklinkRoutingByCost() {
    if (!useCostBasedRouting) return;
    var backlinks = graph.links.filter(function (link) {
      if (!link || !link.circular || selfLinking(link, id)) return false;
      if (!link.source || !link.target) return false;
      return (link.target.column || 0) < (link.source.column || 0);
    });
    if (!backlinks.length) return;
    var hasFinalGeometry = backlinks.every(function (link) {
      return (
        typeof link.source.column === "number" &&
        typeof link.target.column === "number" &&
        Number.isFinite(link.source.y0) &&
        Number.isFinite(link.source.y1) &&
        Number.isFinite(link.target.y0) &&
        Number.isFinite(link.target.y1)
      );
    });
    if (!hasFinalGeometry) return;

    var gap = Math.max(0, Number(circularGap) || 0);
    var height = Math.max(1, (graph.y1 || 0) - (graph.y0 || 0));
    var topLoad = {};
    var bottomLoad = {};
    var topTotalLoad = 0;
    var bottomTotalLoad = 0;

    function visibleWidth(link) {
      return Math.max(link.width || 0, 1) + gap;
    }

    function eachSpannedColumn(link, callback) {
      var sourceCol =
        link.source && typeof link.source.column === "number"
          ? link.source.column
          : 0;
      var targetCol =
        link.target && typeof link.target.column === "number"
          ? link.target.column
          : sourceCol;
      var first = Math.min(sourceCol, targetCol);
      var last = Math.max(sourceCol, targetCol);
      for (var col = first; col <= last; col++) callback(col);
    }

    function changeLoad(link, side, direction) {
      var loads = side === "top" ? topLoad : bottomLoad;
      var amount = visibleWidth(link) * direction;
      if (side === "top") {
        topTotalLoad = Math.max(0, topTotalLoad + amount);
      } else {
        bottomTotalLoad = Math.max(0, bottomTotalLoad + amount);
      }
      eachSpannedColumn(link, function (col) {
        loads[col] = Math.max(0, (loads[col] || 0) + amount);
      });
    }

    graph.links.forEach(function (link) {
      if (!link || !link.circular || selfLinking(link, id)) return;
      if (link.circularLinkType !== "top" &&
          link.circularLinkType !== "bottom") return;
      changeLoad(link, link.circularLinkType, 1);
    });

    var bundlesByKey = new Map();
    backlinks.forEach(function (link) {
      var key =
        String(link.source.column) + "|" + getNodeID(link.target, id);
      var bundle = bundlesByKey.get(key);
      if (!bundle) {
        bundle = {
          key: key,
          links: [],
          sourceColumn: link.source.column || 0,
          target: link.target,
          firstIndex:
            typeof link.index === "number" ? link.index : Infinity
        };
        bundlesByKey.set(key, bundle);
      }
      bundle.links.push(link);
      if (
        typeof link.index === "number" &&
        link.index < bundle.firstIndex
      ) {
        bundle.firstIndex = link.index;
      }
    });

    var bundles = Array.from(bundlesByKey.values());
    bundles.forEach(function (bundle) {
      bundle.totalWidth = bundle.links.reduce(function (total, link) {
        return total + visibleWidth(link);
      }, 0);
      bundle.maxSpan = bundle.links.reduce(function (maxSpan, link) {
        var span = Math.abs(
          (link.source.column || 0) - (link.target.column || 0)
        );
        return Math.max(maxSpan, span);
      }, 0);
      var weightedSourceY = 0;
      var weightedTargetY = 0;
      bundle.links.forEach(function (link) {
        var weight = visibleWidth(link);
        weightedSourceY +=
          ((link.source.y0 + link.source.y1) / 2) * weight;
        weightedTargetY +=
          ((link.target.y0 + link.target.y1) / 2) * weight;
      });
      bundle.sourceY = weightedSourceY / bundle.totalWidth;
      bundle.targetY = weightedTargetY / bundle.totalWidth;
    });
    bundles.sort(function (a, b) {
      if (a.maxSpan !== b.maxSpan) return b.maxSpan - a.maxSpan;
      if (Math.abs(a.totalWidth - b.totalWidth) > 1e-6) {
        return b.totalWidth - a.totalWidth;
      }
      return a.firstIndex - b.firstIndex;
    });

    var assignedBundles = [];

    function averageLoad(link, side) {
      var loads = side === "top" ? topLoad : bottomLoad;
      var total = 0;
      var count = 0;
      eachSpannedColumn(link, function (col) {
        total += loads[col] || 0;
        count++;
      });
      return count ? total / count : 0;
    }

    function crossingPenalty(bundle, side) {
      var penalty = 0;
      assignedBundles.forEach(function (other) {
        if (other.sourceColumn !== bundle.sourceColumn) return;
        var upper = other.sourceY <= bundle.sourceY ? other : bundle;
        var lower = upper === other ? bundle : other;
        var upperSide = upper === bundle ? side : other.chosenSide;
        var lowerSide = lower === bundle ? side : other.chosenSide;
        if (upperSide === "bottom" && lowerSide === "top") {
          penalty += 1;
        }
      });
      return penalty;
    }

    // Strictly interleaved backlink intervals cannot form nested U-routes
    // on one side: moving either shelf away from one leg crosses the other.
    // Include these conflicts in the route cost. Either corridor can already
    // have interleavings, so a raw count must not override all geometry costs.
    function interleavedCrossings(bundle, side) {
      var count = 0;
      assignedBundles.forEach(function (other) {
        if (other.chosenSide !== side) return;
        var a0 = bundle.target.column, a1 = bundle.sourceColumn;
        var b0 = other.target.column, b1 = other.sourceColumn;
        if ((a0 < b0 && b0 < a1 && a1 < b1) ||
            (b0 < a0 && a0 < b1 && b1 < a1)) count++;
      });
      return count;
    }

    function routeCost(bundle, side) {
      var distanceCost = 0;
      var loadCost = 0;
      var directionCost = 0;
      var nodeHintCost = 0;

      bundle.links.forEach(function (link) {
        var weight = visibleWidth(link);
        var sourceY = (link.source.y0 + link.source.y1) / 2;
        var targetY = (link.target.y0 + link.target.y1) / 2;
        var topDetour =
          Math.max(0, sourceY - graph.y0) +
          Math.max(0, targetY - graph.y0);
        var bottomDetour =
          Math.max(0, graph.y1 - sourceY) +
          Math.max(0, graph.y1 - targetY);
        var span = Math.abs(
          (link.source.column || 0) - (link.target.column || 0)
        );
        var localDistanceWeight = circularRouteDistanceWeight(span);
        distanceCost +=
          weight *
          (side === "top" ? topDetour : bottomDetour) /
          height *
          localDistanceWeight;

        loadCost +=
          weight * averageLoad(link, side) / height;

        var verticalDelta = targetY - sourceY;
        if (
          (side === "top" && verticalDelta > 0) ||
          (side === "bottom" && verticalDelta < 0)
        ) {
          directionCost +=
            weight * Math.abs(verticalDelta) / height;
        }

        var sourceHint = link.source.circularLinkType;
        var targetHint = link.target.circularLinkType;
        if (sourceHint && sourceHint !== side) nodeHintCost += weight;
        if (targetHint && targetHint !== side) nodeHintCost += weight * 0.5;
      });

      var normalizer = Math.max(bundle.totalWidth, 1);
      var rawCrossings = crossingPenalty(bundle, side);
      var interleavings = interleavedCrossings(bundle, side);
      var topCorridorLimit = graph.y0 + height * 0.6;
      var fitsTopCorridor =
        bundle.sourceY <= topCorridorLimit &&
        bundle.targetY <= topCorridorLimit;
      var directCorridorSide = fitsTopCorridor ? "top" : null;
      var usesDirectCorridor = side === directCorridorSide;
      var components = {
        distance:
          (distanceCost / normalizer) *
          (usesDirectCorridor ? 0.9 : 1),
        columnLoad: loadCost / normalizer,
        totalLoad:
          (side === "top" ? topTotalLoad : bottomTotalLoad) / height,
        direction:
          (directionCost / normalizer) *
          (usesDirectCorridor ? 0.05 : 1),
        nodeHint:
          (nodeHintCost / normalizer) *
          (usesDirectCorridor ? 0 : 1),
        // If both endpoints fit the lightly expanded upper corridor,
        // the direct wrap is visually unambiguous. The final cross-band
        // clearance phase handles the actual source-leg separation.
        crossings:
          interleavings + (usesDirectCorridor ? 0 : rawCrossings)
      };
      if (!bundle.costComponents) bundle.costComponents = {};
      bundle.costComponents[side] = components;
      return scoreCircularRouteCost(components);
    }

    bundles.forEach(function (bundle) {
      bundle.links.forEach(function (link) {
        changeLoad(link, link.circularLinkType, -1);
      });

      var explicitSide = null;
      var explicitConflict = false;
      bundle.links.forEach(function (link) {
        if (
          link._forceCircularLinkType !== "top" &&
          link._forceCircularLinkType !== "bottom"
        ) return;
        if (explicitSide && explicitSide !== link._forceCircularLinkType) {
          explicitConflict = true;
        }
        explicitSide = link._forceCircularLinkType;
      });

      var topCost = routeCost(bundle, "top");
      var bottomCost = routeCost(bundle, "bottom");
      var topInterleavings = interleavedCrossings(bundle, "top");
      var bottomInterleavings = interleavedCrossings(bundle, "bottom");
      var chosenSide;
      if (explicitSide && !explicitConflict) {
        chosenSide = explicitSide;
      } else if ((topInterleavings === 0) !== (bottomInterleavings === 0)) {
        // Use a conflict-free side when available. If both sides are busy,
        // compare the full costs instead of choosing solely by link count.
        chosenSide = topInterleavings === 0 ? "top" : "bottom";
      } else if (Math.abs(topCost - bottomCost) <= 1e-9) {
        chosenSide =
          bundle.links[0].circularLinkType === "top" ? "top" : "bottom";
      } else {
        chosenSide = topCost < bottomCost ? "top" : "bottom";
      }

      bundle.links.forEach(function (link) {
        link.circularLinkType = chosenSide;
        link._circularRoutingCost = {
          top: topCost,
          bottom: bottomCost,
          chosen: chosenSide,
          components: bundle.costComponents
        };
        trace(link, "cost/backlink-bundle/" + chosenSide);
        changeLoad(link, chosenSide, 1);
      });
      bundle.chosenSide = chosenSide;
      assignedBundles.push(bundle);
    });

    // Greedy choices can strand a later route on an already occupied side.
    // Assign an entire connected conflict component together when its strict
    // interval interleavings admit two corridors. Keep the cost-based fallback
    // for odd cycles and incompatible explicit side overrides.
    var neighbors = bundles.map(function () { return []; });
    for (var i = 0; i < bundles.length; i++) {
      for (var j = i + 1; j < bundles.length; j++) {
        var a0 = bundles[i].target.column, a1 = bundles[i].sourceColumn;
        var b0 = bundles[j].target.column, b1 = bundles[j].sourceColumn;
        if ((a0 < b0 && b0 < a1 && a1 < b1) ||
            (b0 < a0 && a0 < b1 && b1 < a1)) {
          neighbors[i].push(j);
          neighbors[j].push(i);
        }
      }
    }
    var colors = new Map();
    bundles.forEach(function (_, start) {
      if (colors.has(start)) return;
      var component = [start];
      var possible = true;
      colors.set(start, 0);
      for (var q = 0; q < component.length; q++) {
        var current = component[q];
        neighbors[current].forEach(function (next) {
          var wanted = 1 - colors.get(current);
          if (!colors.has(next)) {
            colors.set(next, wanted);
            component.push(next);
          } else if (colors.get(next) !== wanted) possible = false;
        });
      }
      if (!possible || component.length < 2) return;
      var hasConflict = component.some(function (index) {
        return neighbors[index].some(function (next) {
          return bundles[index].chosenSide === bundles[next].chosenSide;
        });
      });
      if (!hasConflict) return;
      var orientation = null;
      var costs = [0, 0];
      component.forEach(function (index) {
        var bundle = bundles[index];
        var color = colors.get(index);
        bundle.links.forEach(function (link) {
          var forced = link._forceCircularLinkType;
          if (forced === "top" || forced === "bottom") {
            var required = color ^ (forced === "bottom" ? 1 : 0);
            if (orientation !== null && orientation !== required) possible = false;
            orientation = required;
          }
          // Load/crossing costs were measured during greedy assignment and
          // depend on its ordering. Choose the component orientation using
          // endpoint geometry, which remains valid for both complete choices.
          var topGeometry = bundle.costComponents.top;
          var bottomGeometry = bundle.costComponents.bottom;
          var topCost = topGeometry.distance + 4 * topGeometry.direction;
          var bottomCost = bottomGeometry.distance + 4 * bottomGeometry.direction;
          costs[0] += (color === 0 ? topCost : bottomCost) * visibleWidth(link);
          costs[1] += (color === 0 ? bottomCost : topCost) * visibleWidth(link);
        });
      });
      if (!possible) return;
      // When one source fans into different targets on opposite bands,
      // match the upper target to the upper corridor. This avoids sending
      // its neighbor's target leg across that upper target's entry arm.
      var preferred = null;
      var preferenceConflict = false;
      component.forEach(function (index, i) {
        component.slice(i + 1).forEach(function (otherIndex) {
          if (colors.get(index) === colors.get(otherIndex)) return;
          var a = bundles[index], b = bundles[otherIndex];
          if (a.target.column === b.target.column) return;
          var sharedSource = a.links.some(function (left) {
            return b.links.some(function (right) { return left.source === right.source; });
          });
          if (!sharedSource || Math.abs(a.targetY - b.targetY) <= 1e-6) return;
          var upperIndex = a.targetY < b.targetY ? index : otherIndex;
          var required = colors.get(upperIndex);
          if (preferred !== null && preferred !== required) preferenceConflict = true;
          preferred = required;
        });
      });
      if (orientation === null && preferred !== null && !preferenceConflict) orientation = preferred;
      if (orientation === null) orientation = costs[0] <= costs[1] ? 0 : 1;
      component.forEach(function (index) {
        var bundle = bundles[index];
        var side = (colors.get(index) ^ orientation) === 0 ? "top" : "bottom";
        bundle.chosenSide = side;
        bundle.links.forEach(function (link) {
          link.circularLinkType = side;
          link._circularRoutingCost.chosen = side;
          trace(link, "cost/backlink-component/" + side);
        });
      });
    });

    // Different target nodes in one column have an endpoint order that column
    // intervals cannot express. Keep an earlier, upper target outside the
    // lower target's bottom bundle by routing its entire return group on top.
    var targetGroups = new Map();
    bundles.forEach(function(bundle) {
      var group = targetGroups.get(bundle.target);
      if (!group) {
        group = { target: bundle.target, y: bundle.targetY,
          min: Infinity, max: -Infinity, bundles: [] };
        targetGroups.set(bundle.target, group);
      }
      group.min = Math.min(group.min, bundle.sourceColumn);
      group.max = Math.max(group.max, bundle.sourceColumn);
      group.bundles.push(bundle);
    });
    var orderedTargets = Array.from(targetGroups.values());
    orderedTargets.forEach(function(upper) {
      var mustUseTop = orderedTargets.some(function(lower) {
        return upper.target.column === lower.target.column && upper.y < lower.y &&
          upper.max < lower.min && lower.bundles.some(function(bundle) {
            return bundle.chosenSide === "bottom";
          });
      });
      var explicitlyBottom = upper.bundles.some(function(bundle) {
        return bundle.links.some(function(link) {
          return link._forceCircularLinkType === "bottom";
        });
      });
      if (!mustUseTop || explicitlyBottom) return;
      // Prefer flipping a whole bipartite component when its target groups
      // have disjoint source ranges. Overlapping ranges need to retain their
      // current corridor, or moving one target can cross another target group.
      var component = [];
      upper.bundles.forEach(function(bundle) {
        var start = bundles.indexOf(bundle);
        if (component.includes(start)) return;
        component.push(start);
      });
      for (var q = 0; q < component.length; q++) {
        neighbors[component[q]].forEach(function(next) {
          if (!component.includes(next)) component.push(next);
        });
      }
      var componentTargets = orderedTargets.filter(function(group) {
        return group.target.column === upper.target.column && group.bundles.some(function(bundle) {
          return component.includes(bundles.indexOf(bundle));
        });
      });
      var overlappingTargets = componentTargets.some(function(a, i) {
        return componentTargets.slice(i + 1).some(function(b) {
          return Math.max(a.min, b.min) <= Math.min(a.max, b.max);
        });
      });
      var canFlip = !overlappingTargets && component.every(function(index) {
        return !bundles[index].links.some(function(link) {
          return link._forceCircularLinkType === "top" || link._forceCircularLinkType === "bottom";
        }) && neighbors[index].every(function(next) {
          return bundles[index].chosenSide !== bundles[next].chosenSide;
        });
      });
      if (canFlip && upper.bundles.every(function(bundle) { return bundle.chosenSide === "bottom"; })) {
        component.forEach(function(index) {
          var bundle = bundles[index];
          bundle.chosenSide = bundle.chosenSide === "top" ? "bottom" : "top";
          bundle.links.forEach(function(link) {
            link.circularLinkType = bundle.chosenSide;
            link._circularRoutingCost.chosen = bundle.chosenSide;
            trace(link, "cost/target-order/component");
          });
        });
        return;
      }
      upper.bundles.forEach(function(bundle) {
        if (bundle.chosenSide === "top") return;
        bundle.chosenSide = "top";
        bundle.links.forEach(function(link) {
          link.circularLinkType = "top";
          link._targetOrderRerouted = true;
          link._circularRoutingCost.chosen = "top";
          trace(link, "cost/target-order/top");
        });
      });
    });
  })();
  
  // Second pass: determine types for self-links based on other circular links of the same node
  graph.links.forEach(function (link) {
    if (link.circular && selfLinking(link, id)) {
      // Find the predominant type of other circular links for this node
      var topCount = 0;
      var bottomCount = 0;
      
      link.source.sourceLinks.forEach(function(l) {
        if (l.circular && !selfLinking(l, id)) {
          if (l.circularLinkType === "top") topCount++;
          else if (l.circularLinkType === "bottom") bottomCount++;
        }
      });
      link.source.targetLinks.forEach(function(l) {
        if (l.circular && !selfLinking(l, id)) {
          if (l.circularLinkType === "top") topCount++;
          else if (l.circularLinkType === "bottom") bottomCount++;
        }
      });
      
      if (topCount > 0 || bottomCount > 0) {
        // Put self-link on opposite side from majority of other circular links
        var otherType = topCount >= bottomCount ? "top" : "bottom";
        link.circularLinkType = otherType === "top" ? "bottom" : "top";
      }
      // else keep the type assigned earlier (for nodes with only self-links)
    }
  });

  // Final override hook (debug / advanced usage):
  // If the input link object has `_forceCircularLinkType` set to "top" or "bottom",
  // respect it. This is intentionally opt-in and uses an underscore-prefixed field to
  // avoid collisions with user data.
  graph.links.forEach(function (link) {
    if (!link || !link.circular) return;
    if (link._forceCircularLinkType !== "top" && link._forceCircularLinkType !== "bottom") return;
    link.circularLinkType = link._forceCircularLinkType;
    link._forcedCircularLinkType = link._forceCircularLinkType;
    trace(link, "final/forced-by-link-flag");
  });

  return graph;
}

// A thick self-loop below the source crowds the gap above a short
// target. Reserve the outside lane before sorting the ports.
function reserveLowerReturns(graph) {
  const labelHeight = 20;
  for (const link of graph.links) {
    const {source, target} = link;
    if (!link.circular || link.isVirtual || link._forceCircularLinkType ||
        source.column !== target.column || !(source.y1 < target.y0) ||
        target.y1 - target.y0 >= labelHeight ||
        !source.sourceLinks.some(l => l.target === source &&
          l.circularLinkType === 'bottom' && l.width >= labelHeight) ||
        target.sourceLinks.some(l => l.target === target)) continue;
    const reverse = target.sourceLinks.find(l => l.circular && l.target === source);
    if (!reverse || reverse._forceCircularLinkType) continue;
    link.circularLinkType = reverse.circularLinkType = 'bottom';
  }
}

// A stack of mutually connected nodes with self-loops can share a top
// envelope. Keep mixed external bundles under the regular cost model.
function routeStackedReturns(graph, column) {
  if (!column) return;
  const stacks = new Map();
  for (const n of graph.nodes) {
    if (!Number.isFinite(n.verticalSort) || column(n) == null ||
        !n.sourceLinks.some(l => l.circular && l.target === n)) continue;
    if (!stacks.has(column(n))) stacks.set(column(n), []);
    stacks.get(column(n)).push(n);
  }
  for (const stack of stacks.values()) {
    if (stack.length < 3) continue;
    const members = new Set(stack);
    const local = [];
    const exits = new Set();
    if (stack.some(n => {
      if (n.targetLinks.some(l => l.circular && column(l.source) !== column(n))) return true;
      const targets = new Set();
      for (const l of n.sourceLinks) {
        if (!l.circular) continue;
        if (column(l.target) !== column(n)) exits.add(l.target);
        if (!members.has(l.target)) continue;
        if (l._forceCircularLinkType) return true;
        targets.add(l.target);
        local.push(l);
      }
      return targets.size !== stack.length;
    }) || exits.size > 1) continue;
    stack.sort((a,b) => b.verticalSort-a.verticalSort);
    if (stack.some((n,i) => i && n.verticalSort === stack[i-1].verticalSort)) continue;
    const first = stack[0], last = stack[stack.length-1];
    for (const l of local) {
      // The boundary loops and ascending returns turn together. Keep
      // the interior departure to the lowest node on the opposite side.
      if (l.source === first || l.source === last || l.source.verticalSort < l.target.verticalSort)
        l.circularLinkType = 'top';
      else if (l.target === last) l.circularLinkType = 'bottom';
    }
  }
}

// Synchronize bidirectional circular links to prevent overlap
// Must be called AFTER selectCircularLinkTypes
function synchronizeBidirectionalLinks(inputGraph, id) {
  let graph = inputGraph;
  
  var processedPairs = new Set();
  
  graph.links.forEach(function (link) {
    if (!link.circular || selfLinking(link, id)) return;
    
    var linkId = getNodeID(link.source, id) + '-' + getNodeID(link.target, id);
    var reverseLinkId = getNodeID(link.target, id) + '-' + getNodeID(link.source, id);
    
    if (processedPairs.has(linkId) || processedPairs.has(reverseLinkId)) return;
    
    // Find reverse link
    var reverseLink = graph.links.find(function(l) {
      return l.circular && 
             !selfLinking(l, id) &&
             getNodeID(l.source, id) === getNodeID(link.target, id) &&
             getNodeID(l.target, id) === getNodeID(link.source, id);
    });
    
    if (reverseLink) {
      // Found a pair - synchronize their types
      // Use the type of the link with larger value, or "top" if equal
      var preferredType;
      var linkForce =
        link._forceCircularLinkType === "top" ||
        link._forceCircularLinkType === "bottom"
          ? link._forceCircularLinkType
          : null;
      var reverseForce =
        reverseLink._forceCircularLinkType === "top" ||
        reverseLink._forceCircularLinkType === "bottom"
          ? reverseLink._forceCircularLinkType
          : null;
      if (linkForce && reverseForce && linkForce !== reverseForce) {
        processedPairs.add(linkId);
        processedPairs.add(reverseLinkId);
        return;
      } else if (linkForce || reverseForce) {
        preferredType = linkForce || reverseForce;
      } else if (link.value > reverseLink.value) {
        preferredType = link.circularLinkType;
      } else if (reverseLink.value > link.value) {
        preferredType = reverseLink.circularLinkType;
      } else {
        // Equal values - prefer "top"
        preferredType = link.circularLinkType === "top" || reverseLink.circularLinkType === "top" ? "top" : "bottom";
      }
      
      link.circularLinkType = preferredType;
      reverseLink.circularLinkType = preferredType;
      
      processedPairs.add(linkId);
      processedPairs.add(reverseLinkId);
    }
  });
  
  return graph;
}

function computeNodeValues(inputGraph) {
  let graph = inputGraph;

  graph.nodes.forEach(function (node) {
    node.partOfCycle = false;
    node.value = Math.max(
      sum(node.sourceLinks, value),
      sum(node.targetLinks, value)
    );
    
    // Count circular link types to determine the predominant type
    var topCount = 0;
    var bottomCount = 0;
    
    node.sourceLinks.forEach(function (link) {
      if (link.circular) {
        node.partOfCycle = true;
        if (link.circularLinkType === "top") topCount++;
        else if (link.circularLinkType === "bottom") bottomCount++;
      }
    });
    node.targetLinks.forEach(function (link) {
      if (link.circular) {
        node.partOfCycle = true;
        if (link.circularLinkType === "top") topCount++;
        else if (link.circularLinkType === "bottom") bottomCount++;
      }
    });
    
    // Assign the predominant type (or "top" if equal)
    if (node.partOfCycle) {
      node.circularLinkType = topCount >= bottomCount ? "top" : "bottom";
    }
  });

  return graph;
}

function computeNodeDepths(inputGraph, sortNodes, align) {
  let graph = inputGraph;

  var nodes, next, x;

  if (sortNodes != null && sortNodes(graph.nodes[0]) != undefined) {
    graph.nodes.sort(function (a, b) {
      return sortNodes(a) < sortNodes(b) ? -1 : 1;
    });

    let c = 0;
    let currentSortIndex = sortNodes(graph.nodes[0]);

    graph.nodes.forEach(function (node) {
      c = sortNodes(node) == currentSortIndex ? c : c + 1;

      currentSortIndex =
        sortNodes(node) == currentSortIndex
          ? currentSortIndex
          : sortNodes(node);
      node.column = c;
    });
  }

  for (
    nodes = graph.nodes, next = [], x = 0;
    nodes.length;
    ++x, nodes = next, next = []
  ) {
    nodes.forEach(function (node) {
      node.depth = x;
      node.sourceLinks.forEach(function (link) {
        if (next.indexOf(link.target) < 0 && !link.circular) {
          next.push(link.target);
        }
      });
    });
  }

  for (
    nodes = graph.nodes, next = [], x = 0;
    nodes.length;
    ++x, nodes = next, next = []
  ) {
    nodes.forEach(function (node) {
      node.height = x;
      node.targetLinks.forEach(function (link) {
        if (next.indexOf(link.source) < 0 && !link.circular) {
          next.push(link.source);
        }
      });
    });
  }

  // assign column numbers, and get max value
  graph.nodes.forEach(function (node) {
    node.column =
      sortNodes == null || sortNodes(graph.nodes[0]) == undefined
        ? align(node, x)
        : node.column;
  });

  return graph;
}

function createVirtualNodes(inputGraph, useVirtualRoutes, id) {
  let graph = inputGraph;

  graph.replacedLinks = [];

  if (useVirtualRoutes) {
    let virtualNodeIndex = -1;
    let virtualLinkIndex = 0;
    let linksLength = graph.links.length;

    for (var linkIndex = 0; linkIndex < linksLength; linkIndex++) {
      var thisLink = graph.links[linkIndex];

      //if the link spans more than 1 column, then replace it with virtual nodes and links
      if (thisLink.target.column - thisLink.source.column < 2) {
        thisLink.linkType = "normal";
      } else {
        thisLink.linkType = "replaced";

        let totalToCreate = thisLink.target.column - thisLink.source.column - 1;

        for (var n = 0; n < totalToCreate; n++) {
          let newNode = {};

          //get the next index number
          virtualNodeIndex = virtualNodeIndex + 1;
          newNode.name = "virtualNode" + virtualNodeIndex;
          newNode.index = "v" + virtualNodeIndex;

          newNode.sourceLinks = [];
          newNode.targetLinks = [];
          newNode.partOfCycle = false;
          newNode.value = thisLink.value;
          newNode.depth = thisLink.source.depth + (n + 1);
          newNode.height = thisLink.source.height - (n + 1);
          newNode.column = thisLink.source.column + (n + 1);
          newNode.virtual = true;
          newNode.replacedLink = thisLink.index;

          graph.nodes.push(newNode);

          let newLink = {};
          let vMinus1 = virtualNodeIndex - 1;
          newLink.source = n == 0 ? thisLink.source : "virtualNode" + vMinus1;
          newLink.target = newNode.name;
          newLink.value = thisLink.value;
          newLink.index = "virtualLink" + virtualLinkIndex;
          virtualLinkIndex = virtualLinkIndex + 1;
          newLink.circular = false;
          newLink.linkType = "virtual";
          newLink.parentLink = thisLink.index;

          graph.links.push(newLink);
        }

        let lastLink = {};
        lastLink.source = "virtualNode" + virtualNodeIndex;
        lastLink.target = thisLink.target;

        lastLink.value = thisLink.value;
        lastLink.index = "virtualLink" + virtualLinkIndex;
        virtualLinkIndex = virtualLinkIndex + 1;
        lastLink.circular = false;
        lastLink.linkType = "virtual";
        lastLink.parentLink = thisLink.index;

        graph.links.push(lastLink);
      }
    }

    let nodeByID = createMap(graph.nodes, id);

    graph.links.forEach(function (link, i) {
      if (link.linkType == "virtual") {
        var source = link.source;
        var target = link.target;
        if (
          (typeof source === "undefined" ? "undefined" : _typeof(source)) !==
          "object"
        ) {
          source = link.source = find(nodeByID, source);
        }
        if (
          (typeof target === "undefined" ? "undefined" : _typeof(target)) !==
          "object"
        ) {
          target = link.target = find(nodeByID, target);
        }
        source.sourceLinks.push(link);
        target.targetLinks.push(link);
      }
    });

    // Archive connected routes together so shared nodes are copied only once.
    clone(graph.links.filter(link => link.linkType === "replaced").reverse()).forEach(link => graph.replacedLinks.push(link));
    let l = graph.links.length;
    while (l--) {
      if (graph.links[l].linkType == "replaced") graph.links.splice(l, 1);
    }

    graph.nodes.forEach(function (node) {
      let sIndex = node.sourceLinks.length;
      while (sIndex--) {
        if (node.sourceLinks[sIndex].linkType == "replaced") {
          node.sourceLinks.splice(sIndex, 1);
        }
      }

      let tIndex = node.targetLinks.length;
      while (tIndex--) {
        if (node.targetLinks[tIndex].linkType == "replaced") {
          node.targetLinks.splice(tIndex, 1);
        }
      }
    });
  }

  return graph;
}

function nodeHeightWithCircularPortGaps(node, graph) {
  var baseHeight = node.value * graph.ky;
  var gap = Math.max(0, Number(graph.circularPortGapPx) || 0);

  function requiredPortHeight(links) {
    var totalWidth = 0;
    var bottomCircularCount = 0;
    links.forEach(function(link) {
      totalWidth += link.width || 0;
      if (link.circular && link.circularLinkType === "bottom") {
        bottomCircularCount++;
      }
    });
    return totalWidth + Math.max(0, bottomCircularCount - 1) * gap;
  }

  return Math.max(
    baseHeight,
    requiredPortHeight(node.sourceLinks),
    requiredPortHeight(node.targetLinks)
  );
}

// Assign nodes' breadths, and then shift nodes that overlap (resolveCollisions)
function computeNodeBreadths() {

  let graph = this.graph;
  const setNodePositions = this.config.nodes.setPositions;
  const id = this.config.id;

  function nodeHeightPx(node) {
    return nodeHeightWithCircularPortGaps(node, graph);
  }

  let columns = groups(graph.nodes, (d) => d.column)
    .sort((a, b) => a[0] - b[0])
    .map((d) => d[1]);

  const nodePadding = this.config.nodes.padding;

  columns.forEach( (nodes) => {
    let nodesLength = nodes.length;

    let totalColumnValue = nodes.reduce(function (total, d) {
      return total + d.value;
    }, 0);

    let preferredTotalGap = graph.y1 - graph.y0 - nodes.reduce(function (sum, d) {
      return sum + (d.virtual ? 0 : nodeHeightPx(d));
    }, 0);
    
    // Cap the gap to prevent huge spaces when scale is small
    // Maximum gap per node should be reasonable (e.g., 2x nodePadding)
    let maxGapPerNode = nodePadding * 2;
    let maxTotalGap = maxGapPerNode * (nodesLength - 1);
    if (preferredTotalGap > maxTotalGap) {
      preferredTotalGap = maxTotalGap;
    }
    // Also ensure gap is not negative
    if (preferredTotalGap < 0) {
      preferredTotalGap = 0;
    }

     const optimizedSort = (a, b) => {
      if (a.circularLinkType == b.circularLinkType) {
        return (
          numberOfNonSelfLinkingCycles(b, id) -
          numberOfNonSelfLinkingCycles(a, id)
        );
      } else if (
        a.circularLinkType == "top" &&
        b.circularLinkType == "bottom"
      ) {
        return -1;
      } else if (a.circularLinkType == "top" && b.partOfCycle == false) {
        return -1;
      } else if (a.partOfCycle == false && b.circularLinkType == "bottom") {
        return -1;
      }
    };

    // Custom sort: primary by verticalSort, secondary: non-cycle nodes first
    // This prevents TOP cycle nodes from dominating top positions when verticalSort is equal.
    const customSort = (a, b) => {
      var vs = b.verticalSort - a.verticalSort;
      if (vs !== 0) return vs;
      // When verticalSort is equal, put non-cycle nodes before cycle nodes
      // This helps cycle nodes settle toward middle instead of top
      if (a.partOfCycle && !b.partOfCycle) return 1;
      if (!a.partOfCycle && b.partOfCycle) return -1;
      return 0;
    };

    this.config.nodes.verticalSort 
    ? nodes.sort(customSort)        // use custom values for sorting
    : nodes.sort(optimizedSort);    // Push any overlapping nodes down.

    if (setNodePositions) {
      let currentY = graph.y0;

      nodes.forEach(function (node, i) {
        if (nodes.length == 1) {
          var h = nodeHeightPx(node);
          node.y0 = sankeyExtent.y1 / 2 - h / 2;
          node.y1 = node.y0 + h;
        } else {
          node.y0 = currentY;
          node.y1 = node.y0 + nodeHeightPx(node);
          currentY = node.y1 + preferredTotalGap / (nodes.length - 1);
        }
      });
    } else {
      nodes.forEach(function (node, i) {
        const cycleInset =
          typeof this.config.nodes.cycleInsetAccessor === "function"
            ? Number(this.config.nodes.cycleInsetAccessor(node)) || 0
            : Number(this.config.nodes.cycleInset) || 0;
        // if the node is in the last column, and is the only node in that column, put it in the centre
        if (node.depth == columns.length - 1 && nodesLength == 1) {
          var h = nodeHeightPx(node);
          node.y0 = graph.y1 / 2 - h / 2;
          node.y1 = node.y0 + h;

          // if the node is in the first column, and is the only node in that column, put it in the centre
        } else if (node.depth == 0 && nodesLength == 1) {
          var h2 = nodeHeightPx(node);
          node.y0 = graph.y1 / 2 - h2 / 2;
          node.y1 = node.y0 + h2;
        } else if (nodesLength == 1) {
          // Single-node columns (common with circular graphs) are best initialized at center.
          // Otherwise the cycle-placement heuristics can pin an isolated node to extreme top/bottom,
          // and relaxation may not recover it cleanly.
          var h3 = nodeHeightPx(node);
          node.y0 = graph.y0 + (graph.y1 - graph.y0) / 2 - h3 / 2;
          node.y1 = node.y0 + h3;
        }

        // if the node has a circular link
        // NOTE: We no longer pin TOP/BOTTOM cycle nodes to the chart extremes.
        // This caused nodes like sosisa ○ to be placed too high and not relax properly.
        // Instead, treat cycle nodes like non-cycle nodes (centered placement) and let
        // relaxation + collision resolution handle their final positions.
        // The circular arc clearance is handled by adjustGraphExtents() later.
        else if (node.partOfCycle) {
          // Use the same centered placement as non-cycle nodes
          let totalNodesHeight = nodes.reduce(function (sum, d) {
            return sum + (d.virtual ? 0 : nodeHeightPx(d));
          }, 0);
          let availableHeight = graph.y1 - graph.y0;
          let totalGap = availableHeight - totalNodesHeight;
          
          let maxGapPerNode = nodePadding;
          if (totalGap > maxGapPerNode * (nodesLength - 1)) totalGap = maxGapPerNode * (nodesLength - 1);
          if (totalGap < 0) totalGap = 0;
          
          let gapPerNode = nodesLength > 1 ? totalGap / (nodesLength - 1) : 0;
          let startY = graph.y0 + (availableHeight - totalNodesHeight - totalGap) / 2;
          
          let accumulatedHeight = 0;
          for (let j = 0; j < i; j++) accumulatedHeight += nodeHeightPx(nodes[j]) + gapPerNode;
          
          node.y0 = startY + accumulatedHeight + cycleInset;
          node.y1 = node.y0 + nodeHeightPx(node);
        } else {
          let totalNodesHeight = nodes.reduce(function (sum, d) {
            return sum + (d.virtual ? 0 : nodeHeightPx(d));
          }, 0);
          let availableHeight = graph.y1 - graph.y0;
          let totalGap = availableHeight - totalNodesHeight;
          
          let maxGapPerNode = nodePadding;
          if (totalGap > maxGapPerNode * (nodesLength - 1)) totalGap = maxGapPerNode * (nodesLength - 1);
          if (totalGap < 0) totalGap = 0;
          
          let gapPerNode = nodesLength > 1 ? totalGap / (nodesLength - 1) : 0;
          let startY = graph.y0 + (availableHeight - totalNodesHeight - totalGap) / 2;
          
          let accumulatedHeight = 0;
          for (let j = 0; j < i; j++) accumulatedHeight += nodeHeightPx(nodes[j]) + gapPerNode;
          
          node.y0 = startY + accumulatedHeight;
          node.y1 = node.y0 + nodeHeightPx(node);
        }
      }, this);
    }
  });

  return graph;
}

function resolveCollisionsAndRelax() {

  let graph = this.graph;
  const id = this.config.id;
  const nodePadding = this.config.nodes.padding;
  const minNodePadding = this.config.nodes.minPadding;
  const iterations = this.config.iterations;
  const circularRelaxationWeight =
    typeof this.config.nodes.circularRelaxationWeight === "number"
      ? this.config.nodes.circularRelaxationWeight
      : 0;

  // When using virtual routes, long-span links are split into multiple virtual segments.
  // If we use raw link.value per segment during relaxation, long links get overweighted
  // (value is effectively multiplied by number of segments), which can stretch the layout.
  // Normalize virtual segment weights by chain length.
  var virtualChainLenByParent = null;
  try {
    if (graph && Array.isArray(graph.links)) {
      var counts = new Map();
      for (var vi = 0; vi < graph.links.length; vi++) {
        var lnk = graph.links[vi];
        if (lnk && lnk.linkType === "virtual" && lnk.parentLink != null) {
          var key = lnk.parentLink;
          counts.set(key, (counts.get(key) || 0) + 1);
        }
      }
      virtualChainLenByParent = counts;
    }
  } catch (e) {
    virtualChainLenByParent = null;
  }

  let columns = groups(graph.nodes, (d) => d.column)
    .sort((a, b) => a[0] - b[0])
    .map((d) => d[1]);

  resolveCollisions.call(this);

  for (var alpha = 1, n = iterations; n > 0; --n) {
    relaxLeftAndRight((alpha *= 0.99), id);
    resolveCollisions.call(this);
  }

  // For each node in each column, check the node's vertical position in relation to its targets and sources vertical position
  // and shift up/down to be closer to the vertical middle of those targets and sources
  function relaxLeftAndRight(alpha, id) {
    var columnsLength = columns.length;

    columns.forEach(function (nodes) {
      var n = nodes.length;
      var depth = nodes[0].depth;

      nodes.forEach(function (node) {
        // check the node is not an orphan
        var nodeHeight;
        if (node.sourceLinks.length || node.targetLinks.length) {
          // NOTE: This used to have a stray trailing semicolon:
          //   if (node.partOfCycle && numberOfNonSelfLinkingCycles(node, id) > 0);
          // which effectively disabled relaxation for cycle nodes and could pin bottom-cycle
          // nodes far from their neighbors. We still allow relaxation, but damp it for cycle
          // nodes so cycles stay stable while not drifting to extreme positions.
          const isCycleNode = node.partOfCycle && numberOfNonSelfLinkingCycles(node, id) > 0;
          // Cycle nodes get reduced relaxation PLUS center gravity to prevent drift to extremes.
          const cycleAlpha = isCycleNode ? alpha * 0.5 : alpha;

          // NOTE: We do NOT hard-pin single-node columns to the vertical center during relaxation.
          // Doing so makes sink/source nodes (e.g. last-column nodes) act as a strong
          // vertical anchor and can drag entire flows downward/upward. Initial placement is handled
          // in computeNodeBreadths(); during relaxation we let them move toward their weighted neighbors.
          if (
            node.targetLinks.length == 1 &&
            node.targetLinks[0].source.sourceLinks.length == 1
          ) {
            let nodeHeight = node.y1 - node.y0;
            node.y0 = node.targetLinks[0].source.y0;
            node.y1 = node.y0 + nodeHeight;
          } else {
            var avg = 0;

            // Use weighted averages to better align nodes with the dominant flow,
            // and for cycle nodes prefer non-circular links so circular routing doesn't
            // pin nodes to extreme top/bottom.
            function realNodeByName(name) {
              if (!name) return null;
              // graph.nodes contains the live node objects with updated y after layout
              for (var i = 0; i < graph.nodes.length; i++) {
                if (graph.nodes[i] && graph.nodes[i].name === name) return graph.nodes[i];
              }
              return null;
            }

            function getRealEndpointNode(link, which) {
              // which: "source" | "target"
              var end = link && link[which];
              if (!end) return end;

              // If endpoint is virtual, use replacedLinks to find the real endpoint.
              // Note: replacedLinks are clones; we map to live nodes by name.
              if (end.virtual && end.replacedLink !== undefined && graph.replacedLinks) {
                var rl = graph.replacedLinks.find(function (x) {
                  return x && x.index === end.replacedLink;
                });
                if (rl && rl[which]) {
                  var nm =
                    typeof rl[which] === "string" ? rl[which] : rl[which].name;
                  var live = realNodeByName(nm);
                  if (live) return live;
                }
              }
              return end;
            }

            function linkRealSourceCenter(l) {
              var src = getRealEndpointNode(l, "source");
              return src ? nodeCenter(src) : undefined;
            }

            function linkRealTargetCenter(l) {
              var tgt = getRealEndpointNode(l, "target");
              return tgt ? nodeCenter(tgt) : undefined;
            }

            function weightedMean(links, accessor) {
              var sw = 0;
              var sx = 0;
              for (var i = 0; i < links.length; i++) {
                var l = links[i];
                var w = l && typeof l.value === "number" ? l.value : 0;
                if (!w) continue;

                // Normalize virtual-link weight so long-span links don't dominate relaxation.
                if (virtualChainLenByParent && l && l.linkType === "virtual" && l.parentLink != null) {
                  var clen = virtualChainLenByParent.get(l.parentLink) || 1;
                  if (clen > 1) w = w / clen;
                }

                if (l && l.circular) {
                  if (!circularRelaxationWeight) continue;
                  w = w * circularRelaxationWeight;
                }
                var x = accessor(l);
                if (!Number.isFinite(x)) continue;
                sw += w;
                sx += w * x;
              }
              return sw ? sx / sw : undefined;
            }

            // IMPORTANT: for virtual routes, use real endpoints to avoid artificial drift
            // from intermediate virtual nodes pulling layout up/down.
            var avgTargetY = weightedMean(node.sourceLinks, linkRealTargetCenter);
            var avgSourceY = weightedMean(node.targetLinks, linkRealSourceCenter);

            if (avgTargetY && avgSourceY) {
              avg = (avgTargetY + avgSourceY) / 2;
            } else {
              avg = avgTargetY || avgSourceY;
            }

            var dy = (avg - nodeCenter(node)) * cycleAlpha;
            // positive if it node needs to move down
            node.y0 += dy;
            node.y1 += dy;
          }
        }
      });
    });
  }

  // For each column, check if nodes are overlapping, and if so, shift up/down
  function resolveCollisions() {
    const baseRadius = this.config.links.circularRadius || 10;
    const graph = this.graph;
    function nodeHeightPx(node) {
      return nodeHeightWithCircularPortGaps(node, graph);
    }
    
    columns.forEach((nodes) => {
      var node,
        dy,
        y = graph.y0,
        n = nodes.length,
        i;

      // Push any overlapping nodes down.
      const customSort = (a, b) =>  b.verticalSort - a.verticalSort;       

      this.config.nodes.verticalSort 
      ? nodes.sort(customSort)        // use custom values for sorting
      : nodes.sort(ascendingBreadth); // Push any overlapping nodes down.

      // First pass: calculate self-links height for all nodes
      for (i = 0; i < n; ++i) {
        nodes[i].selfLinksHeight = getSelfLinksHeight(nodes[i], id, baseRadius);
      }

    // Second pass: position nodes with space for self-links
    // Calculate total height needed for nodes and self-links
      let totalNodesHeight = nodes.reduce((sum, n) => sum + (n.virtual ? 0 : nodeHeightPx(n)), 0);
      let totalSelfLinksHeight = nodes.reduce((sum, n) => sum + (n.selfLinksHeight ? n.selfLinksHeight.top + n.selfLinksHeight.bottom : 0), 0);
      let availableHeight = graph.y1 - graph.y0;
      let maxTotalPadding = availableHeight - totalNodesHeight - totalSelfLinksHeight;
      
      // Cap padding per node to prevent huge gaps when scale is small
      // Use reasonable max padding (2x nodePadding) but don't exceed available space
      let maxPaddingPerNode = maxTotalPadding > 0 
        ? Math.min(nodePadding * 2, maxTotalPadding / Math.max(1, n - 1)) 
        : nodePadding;
      
      for (i = 0; i < n; ++i) {
        node = nodes[i];
        
        // Add space for top self-links before the node
        y += node.selfLinksHeight.top;
        
        dy = y - node.y0;

        if (dy > 0) {
          node.y0 += dy;
          node.y1 += dy;
        }
        
        // Add space for bottom self-links after the node
        // Use capped padding to prevent huge gaps
        let actualPadding = i < n - 1 ? Math.min(nodePadding, maxPaddingPerNode) : 0;
        y = node.y1 + actualPadding + node.selfLinksHeight.bottom;
      }

      // If the bottommost node goes outside the bounds, push it back up.
      dy = y - nodePadding - graph.y1;
      if (dy > 0) {
        (y = node.y0 -= dy), (node.y1 -= dy);

        // Push any overlapping nodes back up.
        for (i = n - 2; i >= 0; --i) {
          node = nodes[i];
          var selfLinkSpace = (node.selfLinksHeight ? node.selfLinksHeight.bottom : 0) + 
                              (nodes[i+1] && nodes[i+1].selfLinksHeight ? nodes[i+1].selfLinksHeight.top : 0);
          dy = node.y1 + minNodePadding + selfLinkSpace - y;
          if (dy > 0) (node.y0 -= dy), (node.y1 -= dy);
          y = node.y0;
        }
      }

      // Center REAL (non-virtual) nodes vertically if there's extra space.
      // Virtual nodes span the entire column for routing, so we only center real nodes.
      var realNodes = nodes.filter(function(nn) { return !nn.isVirtual && !nn.virtual; });
      if (realNodes.length > 0 && realNodes.length < nodes.length) {
        // Column has both real and virtual nodes - center real nodes only
        var realMinY0 = Infinity;
        var realMaxY1 = -Infinity;
        for (var ri = 0; ri < realNodes.length; ++ri) {
          if (realNodes[ri].y0 < realMinY0) realMinY0 = realNodes[ri].y0;
          if (realNodes[ri].y1 > realMaxY1) realMaxY1 = realNodes[ri].y1;
        }
        var realColumnHeight = realMaxY1 - realMinY0;
        var availableSpace = graph.y1 - graph.y0;
        if (realColumnHeight < availableSpace * 0.5) { // Only center if real nodes are small relative to chart
          var centerShift = (availableSpace - realColumnHeight) / 2 - (realMinY0 - graph.y0);
          for (var ri = 0; ri < realNodes.length; ++ri) {
            realNodes[ri].y0 += centerShift;
            realNodes[ri].y1 += centerShift;
          }
        }
      }

      // Compute overall column bounds for clamping
      var minY0 = Infinity;
      var maxY1 = -Infinity;
      for (i = 0; i < n; ++i) {
        if (nodes[i].y0 < minY0) minY0 = nodes[i].y0;
        if (nodes[i].y1 > maxY1) maxY1 = nodes[i].y1;
      }

      // Column bounds clamp:
      // After collision resolution (and centering), a column may drift outside the vertical bounds
      // (e.g. pushed up to fit the bottom, then ends up above graph.y0).
      // Compute a single vertical shift that keeps the entire column within [graph.y0, graph.y1]
      // whenever possible.
      // We need shift >= (graph.y0 - minY0) to satisfy the top bound,
      // and shift <= (graph.y1 - maxY1) to satisfy the bottom bound.
      var lowerShift = graph.y0 - minY0;
      var upperShift = graph.y1 - maxY1;
      var shift = 0;
      if (lowerShift <= upperShift) {
        // Choose the smallest-magnitude shift that still stays within the allowed interval.
        // This clamps 0 into [lowerShift, upperShift].
        shift = Math.max(lowerShift, Math.min(0, upperShift));
      } else {
        // Column is taller than available space; cannot satisfy both bounds.
        // Pick a balanced shift (minimizes worst overflow).
        shift = (lowerShift + upperShift) / 2;
      }
      if (shift !== 0) {
        for (i = 0; i < n; ++i) {
          nodes[i].y0 += shift;
          nodes[i].y1 += shift;
        }
      }
    });
  }

  return graph;
}

// Assign the links y0 and y1 based on source/target nodes position,
// plus the link's relative position to other links to the same node
function computeLinkBreadths(inputGraph, circularPortGap) {
  let graph = inputGraph;

  graph.nodes.forEach(function (node) {
    node.sourceLinks.sort(ascendingTargetBreadth);
    node.targetLinks.sort(ascendingSourceBreadth);
  });
  graph.nodes.forEach(function (node) {
    var y0 = node.y0;
    var y1 = y0;

    // start from the bottom of the node for cycle links
    var y0cycle = node.y1;
    var y1cycle = y0cycle;

    node.sourceLinks.forEach(function (link) {
      if (link.circular) {
        link.y0 = y0cycle - link.width / 2;
        y0cycle = y0cycle - link.width - (circularPortGap || 0);
      } else {
        link.y0 = y0 + link.width / 2;
        y0 += link.width;
      }
    });
    node.targetLinks.forEach(function (link) {
      if (link.circular) {
        link.y1 = y1cycle - link.width / 2;
        y1cycle = y1cycle - link.width - (circularPortGap || 0);
      } else {
        link.y1 = y1 + link.width / 2;
        y1 += link.width;
      }
    });
  });

  return graph;
}

function straigtenVirtualNodes(inputGraph) {
  let graph = inputGraph;

  graph.nodes.forEach(function (node) {
    if (node.virtual) {
      //let nodeHeight = node.y1 - node.y0;
      let dy = 0;

      //if the node is linked to another virtual node, get the difference in y
      //select the node which precedes it first, else get the node after it
      //If next node is real target, align to it so links sort correctly
      if (node.targetLinks[0].source.virtual) {
        dy = node.targetLinks[0].source.y0 - node.y0;
      } else if (node.sourceLinks[0].target.virtual) {
        dy = node.sourceLinks[0].target.y0 - node.y0;
      } else {
        // Last virtual node before real target - align to real target
        dy = node.sourceLinks[0].target.y0 - node.y0;
      }

      node.y0 = node.y0 + dy;
      node.y1 = node.y1 + dy;

      node.targetLinks.forEach(function (l) {
        l.y1 = l.y1 + dy;
      });

      node.sourceLinks.forEach(function (l) {
        l.y0 = l.y0 + dy;
      });
    }
  });

  return graph;
}

function fillHeight(inputGraph) {
  let graph = inputGraph;

  var nodes = graph.nodes;
  var links = graph.links;

  var top = false;
  var bottom = false;

  links.forEach(function (link) {
    if (link.circularLinkType == "top") {
      top = true;
    } else if (link.circularLinkType == "bottom") {
      bottom = true;
    }
  });

  if (top == false || bottom == false) {
    var minY0 = min(nodes, function (node) {
      return node.y0;
    });

    var maxY1 = max(nodes, function (node) {
      return node.y1;
    });

    var currentHeight = maxY1 - minY0;
    var chartHeight = graph.y1 - graph.y0;
    var ratio = chartHeight / currentHeight;

    // Only scale down if nodes are too tall, don't stretch if they're too short
    // This prevents creating huge gaps when scale is small
    if (ratio < 1) {
      let moveScale = scaleLinear()
        .domain([minY0, maxY1])
        .range([graph.y0, graph.y1]);

      nodes.forEach(function (node) {
        node.y0 = moveScale(node.y0);
        node.y1 = moveScale(node.y1);
      });

      links.forEach(function (link) {
        link.y0 = moveScale(link.y0);
        link.y1 = moveScale(link.y1);
        link.width = link.width * ratio;
      });
    }
    // If ratio >= 1, nodes fit fine - don't stretch them to fill entire height
    // This prevents creating huge gaps between nodes
  }

  return graph;
}

function addVirtualPathData(inputGraph, virtualLinkType) {
  let graph = inputGraph;

  graph.virtualLinks = [];
  graph.virtualNodes = [];

  graph.replacedLinks.forEach(function (replacedLink) {
    replacedLink.useVirtual = virtualLinkType == "virtual" ? true : false;

    // Find the first virtual link (starts from replacedLink.source) and last (ends at replacedLink.target)
    let foundFirst = false;
    let foundLast = false;
    
    for (let i = 0; i < graph.links.length; i++) {
      if (graph.links[i].parentLink == replacedLink.index) {
        // First link in chain: source matches AND target is virtual node belonging to this replacedLink
        var link = graph.links[i];
        var isFirst = link.source.index === replacedLink.source.index && 
                      link.target.virtual && link.target.replacedLink === replacedLink.index;
        if (isFirst) {
          replacedLink.y0 = link.y0;
          replacedLink.x0 = link.source.x1;
          replacedLink.width = link.width;
          foundFirst = true;
        }
        // Last link in chain: target matches replacedLink.target (compare by index)
        if (graph.links[i].target.index === replacedLink.target.index) {
          replacedLink.y1 = graph.links[i].y1;
          replacedLink.x1 = graph.links[i].target.x0;
          foundLast = true;
        }
      }
    }
    
    // Fallback to old logic if source/target matching didn't work
    if (!foundFirst || !foundLast) {
      let firstPath = true;
      for (let i = 0; i < graph.links.length; i++) {
        if (graph.links[i].parentLink == replacedLink.index) {
          if (firstPath && !foundFirst) {
            replacedLink.y0 = graph.links[i].y0;
            replacedLink.x0 = graph.links[i].source.x1;
            replacedLink.width = graph.links[i].width;
            firstPath = false;
          } else if (!foundLast) {
            replacedLink.y1 = graph.links[i].y1;
            replacedLink.x1 = graph.links[i].target.x0;
          }
        }
      }
    }
    

    if (virtualLinkType == "both") {
      let columnToTest = replacedLink.source.column + 1;
      let maxColumnToTest = replacedLink.target.column - 1;
      let i = 1;
      let numberOfColumnsToTest = maxColumnToTest - columnToTest + 1;

      for (i = 1; columnToTest <= maxColumnToTest; columnToTest++, i++) {
        graph.nodes.forEach(function (node) {
          if (
            node.column == columnToTest &&
            node.replacedLink != replacedLink.index
          ) {
            var t = i / (numberOfColumnsToTest + 1);

            // Find all the points of a cubic bezier curve in javascript
            // https://stackoverflow.com/questions/15397596/find-all-the-points-of-a-cubic-bezier-curve-in-javascript

            var B0_t = Math.pow(1 - t, 3);
            var B1_t = 3 * t * Math.pow(1 - t, 2);
            var B2_t = 3 * Math.pow(t, 2) * (1 - t);
            var B3_t = Math.pow(t, 3);

            var py_t =
              B0_t * replacedLink.y0 +
              B1_t * replacedLink.y0 +
              B2_t * replacedLink.y1 +
              B3_t * replacedLink.y1;

            var linkY0AtColumn = py_t - replacedLink.width / 2;
            var linkY1AtColumn = py_t + replacedLink.width / 2;

            if (linkY0AtColumn > node.y0 && linkY0AtColumn < node.y1) {
              replacedLink.useVirtual = true;
            } else if (linkY1AtColumn > node.y0 && linkY1AtColumn < node.y1) {
              replacedLink.useVirtual = true;
            } else if (linkY0AtColumn < node.y0 && linkY1AtColumn > node.y1) {
              replacedLink.useVirtual = true;
            }
          }
        });
      }
    }
  });

  //create d path string
  graph.replacedLinks.forEach(function (replacedLink) {
    //replacedLink.width = replacedLink.value * graph.ky;

    if (replacedLink.useVirtual) {
      let pathString = "";
      let firstPath = true;

      for (let i = 0; i < graph.links.length; i++) {
        if (graph.links[i].parentLink == replacedLink.index) {
          if (firstPath) {
            pathString = pathString + graph.links[i].path;
            firstPath = false;
            // Capture source coords from first segment
            replacedLink.y0 = graph.links[i].y0;
            replacedLink.source.x1 = graph.links[i].source.x1; // Ensure source attachment is correct? 
            // Actually y0/y1 on the link itself is what matters for labels
          } else {
            pathString = pathString + graph.links[i].path.replace("M", "L");
          }
          // Capture target coords from last segment
          // Since we iterate all, the last matching one will overwrite this, which is what we want
          replacedLink.y1 = graph.links[i].y1;
        }
      }

      replacedLink.path = pathString;
    } else {
      var normalPath = linkHorizontal()
        .source(function (d) {
          var x = d.x0;
          var y = d.y0;
          return [x, y];
        })
        .target(function (d) {
          var x = d.x1;
          var y = d.y1;
          return [x, y];
        });
      replacedLink.path = normalPath(replacedLink);
    }
  });
  clone(graph.replacedLinks).forEach(link => graph.links.push(link));

  // Virtual entities are a connected graph. Copy that graph once rather
  // than recursively copying the entire graph again for every archived item.
  const archive = clone({
    links: graph.links.filter(link => link.linkType === "virtual").reverse(),
    nodes: graph.nodes.filter(node => node.virtual).reverse(),
  });
  graph.virtualLinks = archive.links;
  graph.virtualNodes = archive.nodes;

  let l = graph.links.length;
  while (l--) {
    if (graph.links[l].linkType == "virtual") graph.links.splice(l, 1);
  }

  let n = graph.nodes.length;
  while (n--) {
    if (graph.nodes[n].virtual) graph.nodes.splice(n, 1);
  }

  return graph;
}

class SankeyChart {
  constructor(config) {
    if (!config.nodes.data) {
      throw "Please supply node data";
    }

    if (!config.links.data) {
      throw "Please supply links data";
    }

    const defaultOptions = {
      align: "left",
      id: (d) => d.name,
      iterations: 32,
      padding: 20,
      width: 1000,
      height: 500,
      useManualScale: false,
      showCanvasBorder: false,
      scale: 0.2,
      nodes: {
        width: 24, //dx
        padding: 25,
        minPadding: 25,
        virtualPadding: 7,
        // If set to "scale", scale up ky (node/link thickness) to better use available height.
        // This helps when capped gap spacing would otherwise leave large top/bottom margins.
        fillHeight: "none",
        horizontalSort: null,
        adaptiveColumnSpacing: false,
        adaptiveColumnSpacingStrength: 1,
        circularSourceOrdering: false,
        verticalSort: null,
        // How much circular links influence vertical relaxation.
        // 0 = ignore circular links (default), 0.2..0.5 = let circular structure pull nodes slightly.
        circularRelaxationWeight: 0,
        // Pull cycle nodes slightly away from the extreme top/bottom (in px).
        // Useful when circular routing reserves a lot of space and some cycle nodes end up too far from center.
        cycleInset: 0,
        // Optional per-node override: (node) => number (px). If provided, overrides cycleInset for that node.
        cycleInsetAccessor: null,
        setPositions: false,
        fill: "grey",
        stroke: "none",
        opacity: 1,
      },
      links: {
        circularGap: 5,
        costBasedCircularRouting: true,
        circularLinkPortionTopBottom: 0.4,
        circularLinkPortionLeftRight: 0.1,
        opacity: 1,
        useVirtualRoutes: true,
        baseRadius: 10,
        verticalMargin: 25,
        virtualLinkType: "both", // ["both", "bezier", "virtual"]
        color: "lightgrey",
        types: null, // e.g. { "optimal": { name: "Optimal", color: "green" }, "critical": { name: "Critical", color: "red" } }
        typeAccessor: (d) => d.type, // function to get link type from data
        typeOrder: null, // e.g. ["critical", "primary", "secondary"] - order from top to bottom
        // How many times to alternate source/target link sorting before fillHeight().
        // More iterations can reduce crossings, especially with virtual routes enabled.
        sortIterations: 6,
        // Additional sorting passes after fillHeight() so ports match final scaled positions/widths.
        postSortIterations: 2,
      },
      arrows: {
        enabled: false,
        color: "DarkSlateGrey",
        length: 10,
        gap: 25,
        headSize: 4,
      },
    };

    this.config = Object.assign({}, defaultOptions, config);
    this.config.nodes = Object.assign({}, defaultOptions.nodes, config.nodes);
    this.config.links = Object.assign({}, defaultOptions.links, config.links);
    this.config.arrows = Object.assign(
      {},
      defaultOptions.arrows,
      config.arrows
    );
  }

  process() {
    const circularPortGapPx = Math.max(
      0,
      Math.min(2, Number(this.config.links.circularGap) || 0)
    );
    // Debug helper: capture backlink order into a specific node across sorting stages.
    // Enable via URL: `?debugBacklinks=1&debugNode=search%20○`
    let _dbgBacklinks = false;
    let _dbgNodeName = "search ○";
    try {
      if (typeof window !== "undefined" && window.location && window.location.search) {
        const sp = new URLSearchParams(window.location.search);
        _dbgBacklinks = sp.get("debugBacklinks") === "1";
        _dbgNodeName = sp.get("debugNode") || _dbgNodeName;
      }
    } catch (e) {
      // ignore
    }
    const _captureBacklinkStage = (stage) => {
      if (!_dbgBacklinks) return;
      try {
        const g = this.graph;
        if (!g || !Array.isArray(g.links) || !Array.isArray(g.nodes)) return;

        const targetNode = g.nodes.find((n) => n && n.name === _dbgNodeName);
        const targetCol =
          targetNode && typeof targetNode.column === "number" ? targetNode.column : null;

        // User-defined backlink: source column is to the RIGHT of target column.
        const raw = g.links.filter((l) => {
          if (!l || !l.source || !l.target) return false;
          if (l.target.name !== _dbgNodeName) return false;
          if (typeof l.source.column !== "number" || typeof l.target.column !== "number")
            return false;
          return l.source.column > l.target.column;
        });

        // Visual order at the target: top->bottom by y1 (when assigned).
        const backlinks = raw
          .slice()
          .sort((a, b) => {
            const ay = typeof a.y1 === "number" ? a.y1 : Number.NEGATIVE_INFINITY;
            const by = typeof b.y1 === "number" ? b.y1 : Number.NEGATIVE_INFINITY;
            if (ay !== by) return ay - by;
            const as =
              a.source && typeof a.source.y0 === "number" && typeof a.source.y1 === "number"
                ? (a.source.y0 + a.source.y1) / 2
                : 0;
            const bs =
              b.source && typeof b.source.y0 === "number" && typeof b.source.y1 === "number"
                ? (b.source.y0 + b.source.y1) / 2
                : 0;
            if (as !== bs) return as - bs;
            return (a.index || 0) - (b.index || 0);
          })
          .map((l) => ({
            index: l.index,
            source: l.source && l.source.name,
            target: l.target && l.target.name,
            sourceCol: l.source && l.source.column,
            targetCol: l.target && l.target.column,
            circular: !!l.circular,
            circularLinkType: l.circularLinkType,
            linkType: l.linkType,
            type: l.type,
            value: l.value,
            width: l.width,
            y0: l.y0,
            y1: l.y1,
          }));

        if (!this._debugBacklinkStages) this._debugBacklinkStages = [];
        this._debugBacklinkStages.push({
          stage,
          target: _dbgNodeName,
          targetCol,
          nodeY0: targetNode && typeof targetNode.y0 === "number" ? targetNode.y0 : null,
          nodeY1: targetNode && typeof targetNode.y1 === "number" ? targetNode.y1 : null,
          count: backlinks.length,
          backlinks,
        });
      } catch (e) {
        // ignore debug failures
      }
    };
    let sortNodes = this.config.nodes.horizontalSort
      ? (node) => node.horizontalSort
      : null;

    let align =
      this.config.align == "left"
        ? left
        : this.config.align == "right"
        ? right
        : this.config.align == "center"
        ? center
        : this.config.align == "center"
        ? center
        : justify;

    //create associations and additional data
    this.graph = computeNodeLinks(
      {
        nodes: this.config.nodes.data,
        links: this.config.links.data,
      },
      this.config.id
    );

    this.graph.nodes.forEach(function(node) {
      delete node._sourceCorridorReordered;
      delete node._staggeredReturnSource;
      delete node._mirrorTopSource;
      delete node._outerTopSource;
      delete node._insetTopSource;
    });

    this.graph.x0 = this.config.padding;
    this.graph.y0 = this.config.padding;
    this.graph.x1 = this.config.width - this.config.padding;
    this.graph.y1 = this.config.height - this.config.padding;
    this.graph.py = 0;

    this.graph = identifyCircles(this.graph, sortNodes);
    this.graph = selectCircularLinkTypes(
      this.graph,
      this.config.id,
      this.config.links.circularGap,
      this.config.links.costBasedCircularRouting
    );
    this.graph = synchronizeBidirectionalLinks(this.graph, this.config.id);
    if (this.config.nodes.verticalSort) routeStackedReturns(this.graph, sortNodes);
    _captureBacklinkStage("after/selectCircularLinkTypes#1");

    this.graph = computeNodeValues(this.graph);
    this.graph = computeNodeDepths(this.graph, sortNodes, align);
    _captureBacklinkStage("after/computeNodeDepths");

    this.graph = createVirtualNodes(
      this.graph,
      this.config.links.useVirtualRoutes,
      this.config.id
    );

    this.graph = adjustSankeySize(
      this.graph,
      this.config.useManualScale,
      this.config.nodes.padding,
      this.config.nodes.width,
      //this.config.nodes.maxHeight,
      this.config.nodes.scaleDomain,
      this.config.nodes.scaleRange,
      this.config.links.circularLinkPortionTopBottom,
      this.config.links.circularLinkPortionLeftRight,
      this.config.scale,
      this.config.links.baseRadius,
      { adaptive: this.config.nodes.adaptiveColumnSpacing,
        strength: this.config.nodes.adaptiveColumnSpacingStrength,
        gap: this.config.links.circularGap, radius: this.config.links.baseRadius }
    );

    // Optional: scale up ky so the diagram occupies more of the available height.
    // Why: `computeNodeBreadths()` caps inter-node gaps to `nodes.padding`, which can leave
    // large top/bottom margins when values are small. Scaling ky increases node/link thickness
    // instead of increasing gaps, improving readability while using the container height.
    //
    // Enable with: nodes: { fillHeight: "scale" }
    if (this.config.nodes && this.config.nodes.fillHeight === "scale") {
      const graph = this.graph;
      const available = graph.y1 - graph.y0;
      const maxGapPerNode = this.config.nodes.padding;

      const cols = groups(graph.nodes, (n) => n.column)
        .sort((a, b) => a[0] - b[0])
        .map((d) => d[1]);

      let scaleUp = Infinity;
      cols.forEach((nodes) => {
        const n = nodes.length;
        const sumVal = sum(nodes, (d) => (d.virtual ? 0 : d.value));
        if (!sumVal || sumVal <= 0) return;
        const neededAtCap = sumVal * graph.ky + Math.max(0, n - 1) * maxGapPerNode;
        if (neededAtCap <= 0) return;
        scaleUp = Math.min(scaleUp, available / neededAtCap);
      });

      if (Number.isFinite(scaleUp) && scaleUp > 1.0001) {
        graph.ky = graph.ky * scaleUp;
        graph.links.forEach(function (link) {
          link.width = link.value * graph.ky;
        });
        this.graph = graph;
      }
    }

    this.graph.circularPortGapPx = circularPortGapPx;

    
    this.graph = computeNodeBreadths.call(this);
    this.graph = resolveCollisionsAndRelax.call(this);
    _captureBacklinkStage("after/computeNodeBreadths#1");
    
    // Recalculate circular link types based on final node positions
    this.graph = selectCircularLinkTypes(
      this.graph,
      this.config.id,
      this.config.links.circularGap,
      this.config.links.costBasedCircularRouting
    );
    // Synchronize bidirectional circular links to prevent overlap
    this.graph = synchronizeBidirectionalLinks(this.graph, this.config.id);
    if (this.config.nodes.verticalSort) routeStackedReturns(this.graph, sortNodes);
    reserveLowerReturns(this.graph);
    _captureBacklinkStage("after/selectCircularLinkTypes#2");
    // Update node circularLinkType based on predominant link types
    this.graph = computeNodeValues(this.graph);
    
    // Recalculate node positions with updated link types
    this.graph = computeNodeBreadths.call(this);
    this.graph = resolveCollisionsAndRelax.call(this);
    _captureBacklinkStage("after/computeNodeBreadths#2");
    // Re-assign link ports after recomputing node positions using the SAME custom
    // circular-aware ordering. `computeLinkBreadths()` sorts circular ports in one
    // bottom-stacked band and can re-introduce backlink braiding/crossings.
    this.graph = sortSourceLinks(
      this.graph,
      this.config.id,
      this.config.links.typeOrder,
      this.config.links.typeAccessor,
      circularPortGapPx
    );
    this.graph = sortTargetLinks(
      this.graph,
      this.config.id,
      this.config.links.typeOrder,
      this.config.links.typeAccessor,
      circularPortGapPx
    );
    _captureBacklinkStage("after/sortTargetLinks#1");

    this.graph = straigtenVirtualNodes(this.graph);

    // Optional debug: enable targeted circular-link logs via query params.
    // Example: `?debugCircular=1&debugCircularIdx=32,62`
    try {
      if (typeof window !== "undefined" && window.location && window.location.search) {
        var sp = new URLSearchParams(window.location.search);
        if (sp.get("debugCircular") === "1") {
          var raw = sp.get("debugCircularIdx") || "";
          var ids = raw
            .split(",")
            .map((s) => Number(String(s).trim()))
            .filter((n) => Number.isFinite(n));
          if (ids.length) {
            this.graph.links.forEach(function (l) {
              if (l && typeof l.index === "number" && ids.indexOf(l.index) !== -1) {
                l._debugCircular = true;
              }
            });
          } else {
            // If no specific indices provided, enable debug for all circular links (noisy).
            this.graph.links.forEach(function (l) {
              if (l && l.circular) l._debugCircular = true;
            });
          }
        }
      }
    } catch (e) {
      // ignore
    }

    this.graph = addCircularPathData(
      this.graph,
      this.config.id,
      this.config.links.circularGap,
      this.config.links.baseRadius,
      this.config.links.verticalMargin
    );
    _captureBacklinkStage("after/addCircularPathData#1");

    this.graph = adjustGraphExtents(
      this.graph,
      this.config.padding,
      this.config.height,
      this.config.width,
      this.config.nodes.width,
      { adaptive: this.config.nodes.adaptiveColumnSpacing,
        strength: this.config.nodes.adaptiveColumnSpacingStrength,
        gap: this.config.links.circularGap, radius: this.config.links.baseRadius }
    );

    // this.graph = computeNodeBreadths(
    //   this.graph,
    //   this.config.nodes.setPositions,
    //   this.config.id
    // );
    this.graph = computeNodeBreadths.call(this);
    this.graph = resolveCollisionsAndRelax.call(this);
    // After shifting nodes we must re-assign link ports using the SAME sorting logic
    // (especially for circular links). Calling computeLinkBreadths() here would re-sort
    // with the generic comparators and can re-introduce braiding/crossings.
    this.graph = sortSourceLinks(
      this.graph,
      this.config.id,
      this.config.links.typeOrder,
      this.config.links.typeAccessor,
      circularPortGapPx
    );
    this.graph = sortTargetLinks(
      this.graph,
      this.config.id,
      this.config.links.typeOrder,
      this.config.links.typeAccessor,
      circularPortGapPx
    );
    _captureBacklinkStage("after/sortTargetLinks#2");
    this.graph = straigtenVirtualNodes(this.graph);

    this.graph = addCircularPathData(
      this.graph,
      this.config.id,
      this.config.links.circularGap,
      this.config.links.baseRadius,
      this.config.links.verticalMargin
    );
    _captureBacklinkStage("after/addCircularPathData#2");

    const sortIters =
      typeof this.config.links.sortIterations === "number"
        ? Math.max(1, Math.floor(this.config.links.sortIterations))
        : 1;
    for (let i = 0; i < sortIters; i++) {
      this.graph = sortSourceLinks(
        this.graph,
        this.config.id,
        this.config.links.typeOrder,
        this.config.links.typeAccessor,
        circularPortGapPx
      );
      this.graph = sortTargetLinks(
        this.graph,
        this.config.id,
        this.config.links.typeOrder,
        this.config.links.typeAccessor,
        circularPortGapPx
      );
      _captureBacklinkStage("after/sortTargetLinks/iter#" + i);
    }

    this.graph = fillHeight(this.graph);
    _captureBacklinkStage("after/fillHeight");

    const postSortIters =
      typeof this.config.links.postSortIterations === "number"
        ? Math.max(0, Math.floor(this.config.links.postSortIterations))
        : 0;
    for (let i = 0; i < postSortIters; i++) {
      this.graph = sortSourceLinks(
        this.graph,
        this.config.id,
        this.config.links.typeOrder,
        this.config.links.typeAccessor,
        circularPortGapPx
      );
      this.graph = sortTargetLinks(
        this.graph,
        this.config.id,
        this.config.links.typeOrder,
        this.config.links.typeAccessor,
        circularPortGapPx
      );
      _captureBacklinkStage("after/postSortTargetLinks/iter#" + i);
    }

    this.graph = addCircularPathData(
      this.graph,
      this.config.id,
      this.config.links.circularGap,
      this.config.links.baseRadius,
      this.config.links.verticalMargin
    );

    this.graph = addCircularPathData(
      this.graph,
      this.config.id,
      this.config.links.circularGap,
      this.config.links.baseRadius,
      this.config.links.verticalMargin
    );

    this.graph = adjustGraphExtents(
      this.graph,
      this.config.padding,
      this.config.height,
      this.config.width,
      this.config.nodes.width,
      { adaptive: this.config.nodes.adaptiveColumnSpacing,
        strength: this.config.nodes.adaptiveColumnSpacingStrength,
        gap: this.config.links.circularGap, radius: this.config.links.baseRadius }
    );

    // Final safety clamp:
    // Multiple passes above (relax + extents adjustments) can result in some columns drifting
    // above graph.y0 (or below graph.y1). Clamp each column back into bounds, then recompute
    // link breadths so ports/links stay attached correctly.
    (function clampColumnsToBounds(chart) {
      var graph = chart.graph;
      if (!graph || !graph.nodes || !graph.nodes.length) return;

      // group nodes by column
      var cols = {};
      graph.nodes.forEach(function (n) {
        var c = n.column;
        if (c == null) return;
        if (!cols[c]) cols[c] = [];
        cols[c].push(n);
      });

      // Compute a stable "top-cycle baseline" derived from the earliest (left-most) column
      // that contains a real top-cycle node. Later columns are allowed to move DOWN to match
      // this baseline (prevents later columns drifting upward above the early columns).
      var baselineTopCycleY = graph.y0;
      var baselineCol = Infinity;
      var minTopByCol = {};
      Object.keys(cols).forEach(function (c) {
        var nodes = cols[c];
        if (!nodes || !nodes.length) return;
        var minTopCycle = Infinity;
        nodes.forEach(function (n) {
          if (n && n.partOfCycle && n.circularLinkType === "top") {
            // Only count "real" cycle participants (exclude pure self-loop-only)
            if (numberOfNonSelfLinkingCycles(n, chart.config.id) > 0) {
              if (n.y0 < minTopCycle) minTopCycle = n.y0;
            }
          }
        });
        if (minTopCycle < Infinity) {
          minTopByCol[c] = minTopCycle;
          var colNum = +c;
          if (isFinite(colNum) && colNum < baselineCol) baselineCol = colNum;
        }
      });
      if (baselineCol < Infinity) {
        baselineTopCycleY = minTopByCol[String(baselineCol)];
      }

      Object.keys(cols).forEach(function (c) {
        var nodes = cols[c];
        if (!nodes || !nodes.length) return;
        var minY0 = Infinity;
        var maxY1 = -Infinity;
        var hasTopCycle = false;
        nodes.forEach(function (n) {
          if (n.y0 < minY0) minY0 = n.y0;
          if (n.y1 > maxY1) maxY1 = n.y1;
          if (n && n.partOfCycle && n.circularLinkType === "top" && numberOfNonSelfLinkingCycles(n, chart.config.id) > 0) {
            hasTopCycle = true;
          }
        });

        // For columns with top-cycle nodes, enforce a shared baseline to avoid drifting upward.
        var targetTop = hasTopCycle ? Math.max(graph.y0, baselineTopCycleY) : graph.y0;
        var lowerShift = targetTop - minY0;
        var upperShift = graph.y1 - maxY1;
        var shift = 0;
        if (lowerShift <= upperShift) {
          shift = Math.max(lowerShift, Math.min(0, upperShift));
        } else {
          // Taller than available: best effort.
          shift = (lowerShift + upperShift) / 2;
        }
        if (shift !== 0) {
          nodes.forEach(function (n) {
            n.y0 += shift;
            n.y1 += shift;
          });
        }
      });
    })(this);

    // Opposite source corridors cannot cross at their departures. Order real
    // source nodes with upward returns first, preserving each band's existing
    // order and the column's occupied height. This opt-in overrides vertical
    // priorities only in columns whose departures would otherwise interleave.
    if (this.config.nodes.circularSourceOrdering) {
      var self = this;
      var sourceColumns = new Map();
      this.graph.nodes.forEach(function(node) {
        delete node._sourceCorridorReordered;
        delete node._staggeredReturnSource;
        delete node._mirrorTopSource;
        delete node._outerTopSource;
        delete node._insetTopSource;
        if (node.virtual) return;
        if (!sourceColumns.has(node.column)) sourceColumns.set(node.column, []);
        sourceColumns.get(node.column).push(node);
      });
      sourceColumns.forEach(function(nodes) {
        nodes.sort(function(a,b) { return a.y0-b.y0; });
        function hasTopReturn(node) {
          return node.sourceLinks.some(function(link) {
            return link.circular && !link.isVirtual && link.source.column>link.target.column &&
              link.circularLinkType === "top";
          });
        }
        if (nodes.some(function(node) { return !Number.isFinite(node.y0) || !Number.isFinite(node.y1); })) return;
        var topNodes = nodes.filter(hasTopReturn);
        if (topNodes.length > 1) {
          var interleaved = topNodes.some(function(top) {
            return nodes.some(function(bottom) {
              return bottom !== top && bottom.y0 < top.y0 && bottom.sourceLinks.some(function(link) {
                return link.circular && !link.isVirtual && link.source.column > link.target.column &&
                  link.circularLinkType === "bottom";
              });
            });
          });
          if (interleaved) topNodes.forEach(function(node) {
            var hasEarlierBottom = nodes.some(function(earlier) {
              return earlier !== node && earlier.y0 < node.y0 && earlier.sourceLinks.some(function(link) {
                return link.circular && !link.isVirtual && link.source.column > link.target.column &&
                  link.circularLinkType === "bottom";
              });
            });
            if (!hasEarlierBottom) node._outerTopSource = true;
            else node._mirrorTopSource = true;
          });
          if (interleaved) {
            // Independent bundles may inset a source into the preceding gap.
            // Shared bundles reserve right-hand corridors for both bands.
            var sharesBottomBundle = nodes.some(function(node) {
              if (!node._mirrorTopSource) return false;
              var destinations = node.sourceLinks.filter(function(link) {
                return link.circular && !link.isVirtual && link.source.column > link.target.column &&
                  link.circularLinkType === "bottom";
              }).map(function(link) { return link.target; });
              return nodes.some(function(earlier) {
                return earlier.y0 < node.y0 && earlier.sourceLinks.some(function(link) {
                  return link.circular && !link.isVirtual && link.circularLinkType === "bottom" &&
                    destinations.includes(link.target);
                });
              });
            });
            if (sharesBottomBundle) {
              // Separate mixed sources horizontally, so both bands can leave
              // on the right without borrowing the incoming corridor.
              var crossingSources=nodes.filter(function(source) {
                return nodes.some(later=>later.y0>source.y0&&hasTopReturn(later)) &&
                  source.sourceLinks.some(l=>l.circular&&!l.isVirtual&&l.source.column>l.target.column);
              });
              function topColumn(node) {
                return Math.min.apply(null,node.sourceLinks.filter(l=>l.circular&&!l.isVirtual&&
                  l.source.column>l.target.column&&l.circularLinkType==="top").map(l=>l.target.column));
              }
              var firstTopColumn=Math.min.apply(null,crossingSources.map(topColumn));
              var orderedSources=crossingSources.slice().sort(function(a,b) {
                var aTop=topColumn(a),bTop=topColumn(b);
                if(!Number.isFinite(aTop)) aTop=firstTopColumn;
                if(!Number.isFinite(bTop)) bTop=firstTopColumn;
                if(aTop!==bTop) return bTop-aTop;
                function destination(node) {
                  var returns=node.sourceLinks.filter(l=>l.circular&&!l.isVirtual&&l.source.column>l.target.column);
                  var bottom=returns.filter(l=>l.circularLinkType==="bottom");
                  return (bottom.length?bottom:returns).map(l=>l.target).sort((a,b)=>b.column-a.column||b.y0-a.y0)[0];
                }
                var at=destination(a),bt=destination(b);
                return bt.column-at.column||bt.y0-at.y0||a.y0-b.y0;
              });
              var sourceGaps=nodes.slice(1).map((node,i)=>node.y0-nodes[i].y1);
              var orderedIndex=0,y=nodes[0].y0;
              nodes=nodes.map(node=>crossingSources.includes(node)?orderedSources[orderedIndex++]:node);
              nodes.forEach(function(node,i) {
                var height=node.y1-node.y0;node.y0=y;node.y1=y+height;y=node.y1+(sourceGaps[i]||0);
              });
              var cursor=nodes[0].x0;
              nodes.forEach(function(source,index) {
                if(index) {
                  var leftRoom=0;
                  ["top","bottom"].forEach(function(band) {
                    var loops=source.sourceLinks.filter(l=>l.circular&&!l.isVirtual&&l.target===source&&l.circularLinkType===band);
                    if(loops.length) leftRoom=Math.max(leftRoom,self.config.links.baseRadius+Math.max.apply(null,loops.map(l=>l.circularPathData.leftNodeBuffer))+
                      loops.reduce((sum,l)=>sum+(l.width||0)+self.config.links.circularGap,0));
                  });
                  cursor+=leftRoom;
                }
                delete source._mirrorTopSource;
                delete source._outerTopSource;
                source._sourceCorridorReordered=true;
                source._staggeredReturnSource=true;
                var width=source.x1-source.x0;
                source.x0=cursor;source.x1=cursor+width;
                var rightRoom=0;
                ["top","bottom"].forEach(function(band) {
                  var links=source.sourceLinks.filter(l=>l.circular&&!l.isVirtual&&l.circularLinkType===band);
                  var total=links.reduce((sum,l)=>sum+(l.width||0)+self.config.links.circularGap,0);
                  var bridge=links.filter(l=>l.target!==source&&l.target.column===source.column)
                    .reduce((largest,l)=>Math.max(largest,(l.width||0)/2+self.config.links.baseRadius),0);
                  rightRoom=Math.max(rightRoom,total+bridge);
                });
                var buffers=source.sourceLinks.filter(l=>l.circular&&!l.isVirtual&&l.circularPathData)
                  .map(l=>l.circularPathData.rightNodeBuffer);
                var buffer=buffers.length?Math.max.apply(null,buffers):0;
                cursor=source.x1+rightRoom+2*self.config.links.baseRadius+buffer+self.config.links.circularGap;
              });
              return;
            }

            var mirroredLinks = [];
            nodes.forEach(function(node) {
              if (!node._mirrorTopSource) return;
              node.sourceLinks.forEach(function(link) {
                if (link.circular && !link.isVirtual && link.source.column > link.target.column &&
                    link.circularLinkType === "top") mirroredLinks.push(link);
              });
            });
            mirroredLinks.sort(function(a,b) { return b.y0-a.y0; });
            var radius = 0;
            var insetRadii = new Map();
            mirroredLinks.forEach(function(link,i) {
              radius = i === 0 ? self.config.links.baseRadius+(link.width||0)/2 : radius+
                ((mirroredLinks[i-1].width||0)+(link.width||0))/2+self.config.links.circularGap;
              insetRadii.set(link.source,Math.max(insetRadii.get(link.source)||0,radius));
            });
            nodes.forEach(function(node) {
              if (!node._mirrorTopSource) return;
              var width = node.x1-node.x0;
              var departure = mirroredLinks.find(function(link) { return link.source === node; });
              var sourceBuffer = departure.circularPathData.rightNodeBuffer;
              var mirrorBuffer = departure.circularPathData.leftNodeBuffer;
              var right = node.x0-sourceBuffer-mirrorBuffer-2*insetRadii.get(node);
              // A source inset must also clear return lanes from preceding
              // columns, including their stroke beside the entire node body.
              self.graph.links.forEach(function(link) {
                var c = link.circularPathData;
                if (!link.circular || link.isVirtual || link.source.column >= node.column ||
                    link.source.column <= link.target.column || !c || link.circularLinkType !== "bottom" ||
                    c.sourceY > node.y1 || c.verticalFullExtent < node.y0) return;
                right = Math.max(right,c.rightFullExtent+(link.width||0)/2+width+self.config.links.circularGap);
              });
              var topWidth = Math.max.apply(null,mirroredLinks.filter(function(link) {
                return link.source === node;
              }).map(function(link) { return link.width||0; }));
              var maxLegX = Infinity;
              nodes.forEach(function(earlier) {
                if (earlier.y0 >= node.y0) return;
                earlier.sourceLinks.forEach(function(link) {
                  if (!link.circular || link.isVirtual || link.source.column <= link.target.column) return;
                  maxLegX = Math.min(maxLegX,earlier.x1-
                    (topWidth+(link.width||0))/2-self.config.links.circularGap);
                });
              });
              var requiredRoom = right+sourceBuffer+insetRadii.get(node)-maxLegX;
              if (requiredRoom > 0) {
                // Reserve only the missing corridor width; later columns move
                // together so the inset does not cross another departure.
                self.graph.nodes.forEach(function(later) {
                  if (later.column < node.column) return;
                  later.x0 += requiredRoom;
                  later.x1 += requiredRoom;
                });
              }
              node.x1 = right;
              node.x0 = right-width;
              node._insetTopSource = true;
            });
          }
          return;
        }
        var ordered = nodes.slice().sort(function(a,b) {
          return Number(hasTopReturn(b))-Number(hasTopReturn(a));
        });
        if (ordered.every(function(node,i) { return node===nodes[i]; })) return;
        var gaps = nodes.slice(1).map(function(node,i) { return node.y0-nodes[i].y1; });
        var y = nodes[0].y0;
        ordered.forEach(function(node,i) {
          var height = node.y1-node.y0;
          node.y0 = y;
          node.y1 = y+height;
          node._sourceCorridorReordered = true;
          y = node.y1+(gaps[i] || 0);
        });
      });
    }

    // Leave a small corridor above sources that must reach the preceding
    // side of their column. These returns still depart on the right.
    if (this.config.nodes.circularSourceOrdering) {
      var wrapColumns=new Map();
      this.graph.nodes.filter(n=>!n.virtual).forEach(function(node) {
        if (!wrapColumns.has(node.column)) wrapColumns.set(node.column,[]);
        wrapColumns.get(node.column).push(node);
      });
      var wrapGap=this.config.links.circularGap,wrapBase=this.config.links.baseRadius;
      wrapColumns.forEach(function(nodes) {
        nodes.sort((a,b)=>a.y0-b.y0);
        for(var i=1;i<nodes.length;i++) {
          var node=nodes[i];
          var top=node.sourceLinks.filter(l=>l.circular&&!l.isVirtual&&l.source.column>l.target.column&&l.circularLinkType==="top");
          if (!top.length) continue;
          var room=node._mirrorTopSource&&!node._insetTopSource ?
            top.reduce((sum,l)=>sum+(l.width||0)+wrapGap,0)+2*wrapBase+wrapGap : 0;
          node.targetLinks.forEach(function(incoming) {
            if (!incoming.circular || incoming.isVirtual || incoming.source!==nodes[i-1]) return;
            var localFrames=incoming.source.sourceLinks.filter(l=>l.circular&&!l.isVirtual&&
              l.source===l.target&&l.circularLinkType==="bottom").reduce((sum,l)=>sum+(l.width||0),0);
            if(!node._mirrorTopSource||node._insetTopSource)
              room=Math.max(room,(incoming.width||0)+localFrames+2*wrapBase+3*wrapGap);
          });
          var missing=room-(node.y0-nodes[i-1].y1);
          if (missing>0) nodes.slice(i).forEach(function(later) {later.y0+=missing;later.y1+=missing;});
        }
      });
    }

    // After clamping columns back into bounds, re-assign link ports using the SAME custom
    // circular-aware ordering. `computeLinkBreadths()` sorts circular ports in a single
    // bottom-stacked band and can re-introduce wrong entry ordering/braiding.
    this.graph = sortSourceLinks(
      this.graph,
      this.config.id,
      this.config.links.typeOrder,
      this.config.links.typeAccessor,
      circularPortGapPx
    );
    this.graph = sortTargetLinks(
      this.graph,
      this.config.id,
      this.config.links.typeOrder,
      this.config.links.typeAccessor,
      circularPortGapPx
    );
    _captureBacklinkStage("after/sortTargetLinks#final");
    this.graph = straigtenVirtualNodes(this.graph);
    if (this.config.nodes.circularSourceOrdering) {
      prepareReturnSourceCorridors(this.graph, this.config.links.circularGap, this.config.links.baseRadius);
    }


    this.graph = addCircularPathData(
      this.graph,
      this.config.id,
      this.config.links.circularGap,
      this.config.links.baseRadius,
      this.config.links.verticalMargin,
      true,
      this.config.nodes.circularSourceOrdering
    );


    this.graph = addVirtualPathData(
      this.graph,
      this.config.links.virtualLinkType
    );

    // Evaluate clearance against the final routed paths, not their temporary segments.
    compactRenderedShelves(this.graph, this.config.links.circularGap || 0,
      this.config.nodes.circularSourceOrdering, this.config.links.baseRadius);
  }

  draw(id) {
    this._disposeLabelSelection?.();
    // select node
    const container = select(`#${id}`);
    container.selectChildren().remove();

    let svg = container
      .append("svg")
      .attr("width", this.config.width)
      .attr("height", this.config.height);

    // Hide only the browser highlight; keep the native selection available to
    // the host's comment UI. Other document text keeps its normal selection.
    svg.append("style").text(".sankey-comment-anchor::selection { background-color: transparent; color: inherit; }");

    // Root group for all chart content. We'll optionally translate it in Y at the end
    // to center (and fully fit) the rendered content inside the SVG viewport.
    let g = svg.append("g").attr("transform", "translate(0,0)");
    
    // Store references for unlock handler
    const gRef = g;
    const linkLabelsRef = () => linkLabels; // Will be defined later

    let linkG = g
      .append("g")
      .attr("class", "links")
      .attr("fill", "none")
      .attr("stroke-opacity", this.config.links.opacity)
      .selectAll("path");

    // Render order (z-order):
    // SVG paints in DOM order (later elements are on top). To avoid ugly visual crossings
    // and to match the expected "entry order" when links overlap, we draw:
    // - circular links first (behind),
    // - then non-circular links,
    // - within each group: thinner first, thicker last.
    const linksForDraw = this.graph.links
      .slice()
      .sort((a, b) => {
        const aGroup = a && a.circular ? 0 : 1;
        const bGroup = b && b.circular ? 0 : 1;
        if (aGroup !== bGroup) return aGroup - bGroup;

        const aw = a && typeof a.width === "number" ? a.width : 0;
        const bw = b && typeof b.width === "number" ? b.width : 0;
        if (aw !== bw) return aw - bw;

        const ai = a && typeof a.index === "number" ? a.index : 0;
        const bi = b && typeof b.index === "number" ? b.index : 0;
        return ai - bi;
      });

    const linkLabelsG = g.append("g")
      .attr("class", "link-labels")
      .style("pointer-events", "none");

    const linkLabels = linkLabelsG.selectAll(".link-label-group")
      .data(linksForDraw)
      .enter()
      .append("g")
      .attr("class", "link-label-group")
      .attr("data-link-source", d => this.config.id(d.source))
      .attr("data-link-target", d => this.config.id(d.target))
      .style("opacity", 0)
      .style("pointer-events", "visiblePainted")
      .style("cursor", "text")
      .style("user-select", "text")
      .style("-webkit-user-select", "text");

    let commentedAnchors = new Set();
    let focusedCommentAnchor = null;
    let commentHighlights = {refresh() {}, dispose() {}};
    let commentFocusOwned = false;
    const visibleLinks = new Set();
    const labelModes = new WeakMap();
    const preserveCommentedNames = () => {
      for (const anchor of commentedAnchors)
        if (!anchor.parentElement.classList.contains("link-label-group"))
          anchor.style.opacity = "1";
    };
    const refreshLabelPaint = () => {
      linkLabels.each(function(d) {
        const texts = select(this).selectAll("text");
        const anchors = texts.nodes().filter(text => text.textContent.trim());
        const annotated = anchors.filter(text => commentedAnchors.has(text));
        // One value per link. Prefer its existing quote so the host's comment
        // remains clickable, replacing (rather than adding to) the hover label.
        const preferred = annotated.includes(focusedCommentAnchor) ? focusedCommentAnchor
          : annotated.find(text => labelModes.get(text)) || annotated[0]
          || anchors.find(text => labelModes.get(text));
        const painted = visibleLinks.has(d) && !!preferred;
        texts.each(function() {
          const visible = painted && this === preferred;
          this.style.opacity = visible ? "1" : "0";
          this.style.pointerEvents = visible ? "visiblePainted" : "none";
        });
        this.style.opacity = painted ? "1" : "0";
      });
      preserveCommentedNames();
    };
    const showLinkLabels = visible => {
      visibleLinks.clear();
      linkLabels.each(l => {
        if (typeof visible === "function" ? visible(l) : visible) visibleLinks.add(l);
      });
      refreshLabelPaint();
    };
    // Keep anchor text in the DOM, even when a label is not currently painted.
    // Replacing textContent or using visibility:hidden invalidates host quotes.
    const setLabelMode = (mode, hoveredNode) => {
      for (const position of ["source", "target", "self"])
        linkLabels.select(`.link-label-${position}`).each(function(l) {
          labelModes.set(this, !!_linkLabelText(l, position, mode, hoveredNode));
        });
      refreshLabelPaint();
    };
    const linkHasComment = link => [...commentedAnchors].some(anchor =>
      anchor.parentElement.classList.contains("link-label-group") && anchor.__data__ === link);

    // Avoid flicker on node mouseleave:
    // We fade labels out (opacity transition) and only THEN reset their text/anchor positions.
    // Otherwise, the immediate reset can be visible for a single frame while opacity > 0.
    let pendingLabelResetTimer = null;
    let pendingLabelHideTimer = null;
    let pendingHoverTimer = null;
    let pendingRestoreTimer = null;
    let hoverLocked = false; // When true, mouseleave won't restore state
    let lockedHoverCallback = null; // Stores the hover effect to replay on lock
    
    const cancelPendingHover = () => {
      if (pendingHoverTimer != null) {
        try { clearTimeout(pendingHoverTimer); } catch (e) { /* ignore */ }
        pendingHoverTimer = null;
      }
    };
    
    const cancelPendingRestore = () => {
      if (pendingRestoreTimer != null) {
        try { clearTimeout(pendingRestoreTimer); } catch (e) { /* ignore */ }
        pendingRestoreTimer = null;
      }
    };
    
    const unlockHover = () => {
      hoverLocked = false;
      lockedHoverCallback = null;
    };
    
    const scheduleHover = (callback) => {
      cancelPendingHover();
      cancelPendingRestore(); // Cancel any pending restore when starting new hover
      lockedHoverCallback = callback; // Store for potential lock
      pendingHoverTimer = setTimeout(() => {
        pendingHoverTimer = null;
        if (!labelSelection.active()) callback();
      }, 120); // hover intent delay
    };
    
    const scheduleRestore = (callback) => {
      if (hoverLocked) return; // Don't restore if hover is locked
      cancelPendingRestore();
      pendingRestoreTimer = setTimeout(() => {
        pendingRestoreTimer = null;
        callback();
      }, 150); // delay restore longer than hover intent to prevent flicker
    };
    
    const cancelPendingLabelHide = () => {
      if (pendingLabelHideTimer != null) {
        try { clearTimeout(pendingLabelHideTimer); } catch (e) { /* ignore */ }
        pendingLabelHideTimer = null;
      }
    };
    
    const scheduleLabelHide = (callback) => {
      cancelPendingLabelHide();
      pendingLabelHideTimer = setTimeout(() => {
        pendingLabelHideTimer = null;
        callback();
      }, 50); // small delay to allow transition to link
    };
    
    const scheduleLabelResetAfterFade = () => {
      if (pendingLabelResetTimer != null) {
        try { clearTimeout(pendingLabelResetTimer); } catch (e) { /* ignore */ }
      }
      pendingLabelResetTimer = setTimeout(() => {
        pendingLabelResetTimer = null;
        // Restore default (link-hover) label placement
        setLabelMode("link");

        // Reset any hover-time Y overrides
        linkLabels.select(".link-label-source").attr("y", l => _linkLabelAnchorY(l, "source", "below"));
        linkLabels.select(".link-label-target").attr("y", l => _linkLabelAnchorY(l, "target", "below"));
      }, 10); // small delay to batch updates
    };
    
    // Restore all elements to default state (used when unlocking hover)
    const restoreAllToDefault = () => {
      const defaultLinkOpacity = this.config.links.opacity;
      const defaultNodeOpacity = this.config.nodes.opacity;
      
      // Restore all links
      gRef.selectAll(".sankey-link")
        .style("stroke-opacity", defaultLinkOpacity)
        .style("pointer-events", "visibleStroke");
      
      // Restore all nodes
      gRef.selectAll(".nodes g rect")
        .style("opacity", defaultNodeOpacity)
        .style("pointer-events", "visible");
      gRef.selectAll(".nodes g text")
        .style("opacity", 1);
        
      // Hide labels
      showLinkLabels(false);
    };
    
    const cancelLabelChanges = () => {
      cancelPendingHover();
      cancelPendingRestore();
      cancelPendingLabelHide();
      if (pendingLabelResetTimer != null) {
        clearTimeout(pendingLabelResetTimer);
        pendingLabelResetTimer = null;
      }
    };
    const labelSelection = linkLabelSelection(svg.node(), linkLabelsG.node(),
      () => { hoverLocked = true; }, cancelLabelChanges);
    const onDocumentClick = event => {
      if (commentTarget && (commentTarget === event.target || commentTarget.contains(event.target)) && labelSelection.active()) return;
      if (labelSelection.keepOnClick(event)) return;
      labelSelection.release();
      if (hoverLocked) {
        unlockHover();
        restoreAllToDefault();
      }
    };
    svg.node().ownerDocument.addEventListener("click", onDocumentClick);
    this._disposeLabelSelection = () => {
      cancelLabelChanges();
      labelSelection.dispose();
      commentHighlights.dispose();
      svg.node().ownerDocument.removeEventListener("click", onDocumentClick);
    };

    let commentTarget = null;
    const percentageFor = link => linkLabels
      .filter(l => l === link || l.index === link.index)
      .selectAll("text")
      .filter(function() { return !!this.textContent.trim() && this.style.opacity === "1"; })
      .node();
    const activateComment = function(event, data, enter, text) {
      if (event.button != null && event.button !== 0) return;
      commentHighlights.refresh();
      commentFocusOwned = false;
      labelSelection.release();
      enter.call(this, event, data);
      cancelLabelChanges();
      lockedHoverCallback?.();
      hoverLocked = true;
      const anchor = text();
      const existing = commentedAnchors.has(anchor) || linkHasComment(data);
      if (existing) clearChartSelection(svg.node());
      if (existing || selectCommentText(anchor)) {
        labelSelection.hold();
        commentTarget = this;
      }
    };

    // Source label (For Backlinks)
    linkLabels.append("text")
      .attr("class", "link-label-source sankey-comment-anchor")
      .attr("id", d => `${id}-link-${d.index}-source-percent`)
      .attr("x", d => _linkLabelAnchorX(d, "source"))
      .attr("y", d => _linkLabelAnchorY(d, "source", "below"))
      .style("font-size", "10px")
      .style("fill", "black")
      .style("font-family", "sans-serif")
      .text(d => _isSelfLinkForLabels(d) ? "" : d.value + "%");

    // Target label (For Normal Links)
    linkLabels.append("text")
      .attr("class", "link-label-target sankey-comment-anchor")
      .attr("id", d => `${id}-link-${d.index}-target-percent`)
      .attr("x", d => {
        return _linkLabelAnchorX(d, "target");
      })
      .attr("y", d => _linkLabelAnchorY(d, "target", "below"))
      .attr("text-anchor", "end")
      .text(d => _isSelfLinkForLabels(d) ? "" : d.value + "%")
      .style("font-size", "10px")
      .style("fill", "black")
      .style("font-family", "sans-serif");

    // Self-Link Label (Inside Arc)
    linkLabels.append("text")
      .attr("class", "link-label-self sankey-comment-anchor")
      .attr("id", d => `${id}-link-${d.index}-self-percent`)
      .attr("x", d => {
        if (d.circular && d.circularPathData) {
            // Always keep self-loop label horizontally centered in the loop rectangle.
            // (We avoid overlap with the node title by adjusting Y only.)
            const c = d.circularPathData;
            return (c.leftFullExtent + c.rightFullExtent) / 2;
        }
        return 0;
      })
      .attr("y", d => {
        if (d.circular && d.circularPathData) {
            return _selfLoopLabelAnchorY(d) + 1; // +1px visual adjustment
        }
        return 0;
      })
      // Use true vertical centering (baseline-independent) so the label sits in the visual center.
      .attr("dominant-baseline", "middle")
      .attr("text-anchor", "middle")
      .style("font-size", "10px")
      .style("fill", "black")
      .style("font-family", "sans-serif")
      .text(d => _linkLabelText(d, "self", "link"));

    setLabelMode("link");

    let nodeG = g
      .append("g")
      .attr("class", "nodes")
      .attr("font-family", "sans-serif")
      .attr("font-size", 10)
      .selectAll("g");

    let node = nodeG.data(this.graph.nodes).enter().append("g");

    node
      .append("rect")
      .attr("x", (d) => d.x0)
      .attr("y", (d) => d.y0)
      .attr("height", (d) => d.y1 - d.y0)
      .attr("width", (d) => d.x1 - d.x0)
      .style("fill", this.config.nodes.fill)
      .style("stroke", this.config.nodes.stroke)
      .style("opacity", this.config.nodes.opacity)
      .style("cursor", "pointer")
      .style("pointer-events", "visible");

    const nodeLabels = node
      .append("text")
      .attr("class", "sankey-comment-anchor")
      .attr("id", d => `${id}-node-label-${encodeURIComponent(String(this.config.id(d)))}`)
      .style("user-select", "text")
      .style("-webkit-user-select", "text")
      .attr("x", (d) => (d.x0 + d.x1) / 2)
      .attr("y", (d) => d.y0 - 8)
      .attr("text-anchor", "middle");

    const nodeId = this.config.id;
    nodeLabels.each(function(d) {
      const text = select(this);
      const x = (d.x0 + d.x1) / 2;
      const lines = _nodeLabelLines(nodeId(d));
      if (lines.length === 1) {
        text.attr("dy", "0.35em").text(lines[0]);
        return;
      }

      text.attr("y", d.y0 - 10).attr("dy", null);
      text
        .append("tspan")
        .attr("x", x)
        .attr("dy", "-0.55em")
        .text(lines[0]);
      text
        .append("tspan")
        .attr("x", x)
        .attr("dy", "1.1em")
        .text(lines[1]);
    });

    const sankeyGraph = this.graph;
    node.attr("aria-label", function (d) {
      return d.name;
    });

    // Node hover handlers
    const graphLinks = this.graph.links;
    const nodeOpacity = this.config.nodes.opacity;
    const linkOpacity = this.config.links.opacity;
    
    const onNodeEnter = function(event, d) {
        // Cancel any pending operations
        cancelPendingHover();
        cancelPendingLabelHide();
        if (pendingLabelResetTimer != null) {
          try { clearTimeout(pendingLabelResetTimer); } catch (e) { /* ignore */ }
          pendingLabelResetTimer = null;
        }
        
        const nodeEl = this;
        const dimOpacity = 0.1;
        
        scheduleHover(() => {
          // Find all links connected to this node (using Set of indices for reliable comparison)
          const connectedLinkIndices = new Set();
          graphLinks.forEach((link, idx) => {
            // Check both by reference and by name (in case objects differ)
            // Also handle the case where source/target are objects with 'index' or 'name' properties
            // For sankey-plus, source/target are usually node objects
            
            let sourceMatch = false;
            let targetMatch = false;
            
            if (link.source === d) sourceMatch = true;
            else if (link.source && d && link.source.index !== undefined && link.source.index === d.index) sourceMatch = true;
            else if (link.source && d && link.source.name !== undefined && link.source.name === d.name) sourceMatch = true;
            
            if (link.target === d) targetMatch = true;
            else if (link.target && d && link.target.index !== undefined && link.target.index === d.index) targetMatch = true;
            else if (link.target && d && link.target.name !== undefined && link.target.name === d.name) targetMatch = true;
            
            if (sourceMatch || targetMatch) {
              connectedLinkIndices.add(link.index !== undefined ? link.index : idx);
            }
          });
          
          // Find all connected nodes (by name for reliable matching)
          const connectedNodeNames = new Set([d.name]);
          graphLinks.forEach((link, idx) => {
            const linkIdx = link.index !== undefined ? link.index : idx;
            if (connectedLinkIndices.has(linkIdx)) {
              if (link.source && link.source.name) connectedNodeNames.add(link.source.name);
              if (link.target && link.target.name) connectedNodeNames.add(link.target.name);
            }
          });
          
          // Dim all links, highlight connected ones
          g.selectAll(".sankey-link")
            .style("stroke-opacity", (linkData, i) => {
              const linkIdx = linkData.index !== undefined ? linkData.index : i;
              return connectedLinkIndices.has(linkIdx) ? linkOpacity : dimOpacity;
            })
            .style("pointer-events", (linkData, i) => {
              const linkIdx = linkData.index !== undefined ? linkData.index : i;
              return connectedLinkIndices.has(linkIdx) ? "stroke" : "none";
            });
          
          // Dim all nodes, highlight connected ones
          g.selectAll(".nodes g rect")
            .style("opacity", nodeData => 
              connectedNodeNames.has(nodeData.name) ? nodeOpacity : dimOpacity
            )
            .style("pointer-events", nodeData => 
              connectedNodeNames.has(nodeData.name) ? "visible" : "none"
            );
          g.selectAll(".nodes g text")
            .style("opacity", nodeData => 
              connectedNodeNames.has(nodeData.name) ? 1 : dimOpacity
            );
          
          // Show labels for connected links
          showLinkLabels(l => {
            const linkIdx = l.index;
            return connectedLinkIndices.has(linkIdx) ? 1 : 0;
          });

          // Node-hover mode: show % at the neighbor end without replacing the quote text.
          setLabelMode("node", d);

          // Small special-case: incoming backlinks from sosisa ◐ into schedule ◐ / schedule ●
          // when shown at TARGET end on node-hover can overlap the circular arc or a nearby node title.
          // Put the % above the link stroke at the target end for those specific links.
          linkLabels.select(".link-label-target")
            .attr("y", function(l) {
              const base = _linkLabelAnchorY(l, "target", "below");
              const txt = this.textContent;
              if (!txt) return base;
              if (l && l.circular && l.source && l.target) {
                const s = l.source.name;
                const t = l.target.name;
                const needsAbove =
                  // sosisa ◐ -> schedule ◐/● (bottom circular)
                  (l.circularLinkType === "bottom" && s === "sosisa ◐" && (t === "schedule ◐" || t === "schedule ●")) ||
                  // schedule ○ -> search ◐/● (circular arcs; keep percent above the arc)
                  (s === "schedule ○" && (t === "search ◐" || t === "search ●"));

              if (needsAbove) return _linkLabelAnchorY(l, "target", "above");
            }
            return base;
          });
        });
      };
    node
      .on("mouseenter", onNodeEnter)
      .on("mouseleave", function() {
        cancelPendingHover();
        
        // Use delayed restore to avoid flicker when moving to a connected link/node
        scheduleRestore(() => {
          // Restore all links
          g.selectAll(".sankey-link")
            .style("stroke-opacity", linkOpacity)
            .style("pointer-events", "visibleStroke");
          
          // Restore all nodes
          g.selectAll(".nodes g rect")
            .style("opacity", nodeOpacity)
            .style("pointer-events", "visible");
          g.selectAll(".nodes g text")
            .style("opacity", 1);
            
          // Hide all link labels
          showLinkLabels(false);
          scheduleLabelResetAfterFade();
        });
      })
      .on("mouseup", function(event, d) {
        // Let native annotation hit testing run on text clicks. Selecting the
        // name here would make the host treat an existing thread as a new quote.
        if (event.target.closest?.(".sankey-comment-anchor") === select(this).select("text").node()) {
          cancelLabelChanges();
          return;
        }
        activateComment.call(this, event, d, onNodeEnter, () => select(this).select("text").node());
      })
      .on("click", function(event, d) {
        if (event.button != null && event.button !== 0) return;
        copyChartText(svg.node(), chartElementText(d));
        const name = select(this).select("text").node();
        if (event.target.closest?.(".sankey-comment-anchor") === name) {
          focusAfterHostClick(event, name);
          return;
        }
        commentHighlights.refresh();
        if (!commentedAnchors.has(select(this).select("text").node())) event.stopPropagation();
        if (commentTarget !== this || !labelSelection.active())
          activateComment.call(this, event, d, onNodeEnter, () => select(this).select("text").node());
      });

    var link = linkG.data(linksForDraw).enter().append("g");

    const linkTypes = this.config.links.types;
    const typeAccessor = this.config.links.typeAccessor;
    const defaultLinkColor = this.config.links.color;

    const getLinkColor = (d) => {
      if (linkTypes && typeAccessor) {
        const linkType = typeAccessor(d);
        if (linkType && linkTypes[linkType]) {
          return linkTypes[linkType].color || defaultLinkColor;
        }
      }
      return defaultLinkColor;
    };

    const dimOpacity = 0.1;
    const normalLinkOpacity = this.config.links.opacity;
    const normalNodeOpacity = this.config.nodes.opacity;

    const onLinkEnter = function(event, d) {
        // Cancel any pending operations
        cancelPendingHover();
        cancelPendingLabelHide();
        
        const linkEl = this;
        
        scheduleHover(() => {
          // Ensure link-hover rules are active (in case we last hovered a node).
          setLabelMode("link");

          linkLabels.select(".link-label-source").attr("y", l => _linkLabelAnchorY(l, "source", "below"));
          linkLabels.select(".link-label-target").attr("y", l => _linkLabelAnchorY(l, "target", "below"));

          // Dim all links
          g.selectAll(".sankey-link")
            .style("stroke-opacity", dimOpacity)
            .style("pointer-events", "none");
          
          // Dim all nodes
          g.selectAll(".nodes g rect")
            .style("opacity", dimOpacity)
            .style("pointer-events", "none");
          g.selectAll(".nodes g text")
            .style("opacity", dimOpacity);
          
          // Highlight hovered link
          select(linkEl)
            .style("stroke-opacity", normalLinkOpacity)
            .style("pointer-events", "visibleStroke");
          
          // Show labels for this link (and its siblings if virtualized)
          // We need to match the data bound to labels
          const thisLinkIndex = d.index;
          const thisParentLink = d.parentLink;
          
          showLinkLabels((l) => {
            if (l.index === thisLinkIndex) return 1;
            if (thisParentLink !== undefined && l.parentLink === thisParentLink) return 1;
            return 0;
          });
          
          // Highlight connected nodes
          g.selectAll(".nodes g")
            .filter((nodeData) => {
              return (
                nodeData === d.source ||
                nodeData === d.target ||
                (d.source && nodeData.index === d.source.index) ||
                (d.target && nodeData.index === d.target.index) ||
                (d.source && nodeData.name === d.source.name) ||
                (d.target && nodeData.name === d.target.name)
              );
            })
            .selectAll("rect")
            .style("opacity", normalNodeOpacity)
            .style("pointer-events", "visible");
          g.selectAll(".nodes g")
            .filter((nodeData) => {
              return (
                nodeData === d.source ||
                nodeData === d.target ||
                (d.source && nodeData.index === d.source.index) ||
                (d.target && nodeData.index === d.target.index) ||
                (d.source && nodeData.name === d.source.name) ||
                (d.target && nodeData.name === d.target.name)
              );
            })
            .selectAll("text")
            .style("opacity", 1);
          preserveCommentedNames();
        });
      };

    link
      .filter((d) => d.path)
      .append("path")
      .attr("class", (d) => {
        const baseClass = "sankey-link";
        if (linkTypes && typeAccessor) {
          const linkType = typeAccessor(d);
          if (linkType) {
            return `${baseClass} sankey-link-type-${linkType}`;
          }
        }
        return baseClass;
      })
      .attr("d", (d) => d.path)
      .style("fill", "none")
      .style("stroke-width", (d) => Math.max(1, d.width))
      .style("stroke", getLinkColor)
      .style("cursor", "pointer")
      .style("pointer-events", "visibleStroke")
      .on("mouseup", function(event, d) {
        activateComment.call(this, event, d, onLinkEnter, () => percentageFor(d));
      })
      .on("click", function(event, d) {
        if (event.button != null && event.button !== 0) return;
        copyChartText(svg.node(), chartElementText(d, true));
        commentHighlights.refresh();
        if (!linkHasComment(d)) event.stopPropagation();
        if (commentTarget !== this || !labelSelection.active())
          activateComment.call(this, event, d, onLinkEnter, () => percentageFor(d));
      })
      .on("mouseenter", onLinkEnter)
      .on("mouseleave", function() {
        cancelPendingHover();
        
        scheduleRestore(() => {
          // Restore all links
          g.selectAll(".sankey-link")
            .style("stroke-opacity", normalLinkOpacity)
            .style("pointer-events", "visibleStroke");
          
          // Restore all nodes
          g.selectAll(".nodes g rect")
            .style("opacity", normalNodeOpacity)
            .style("pointer-events", "visible");
          g.selectAll(".nodes g text")
            .style("opacity", 1);
            
          // Hide labels
          showLinkLabels(false);
        });
      });

    link.attr("aria-label", function (d) {
      let typeName = "";
      if (linkTypes && typeAccessor) {
        const linkType = typeAccessor(d);
        if (linkType && linkTypes[linkType]) {
          typeName = "\nType: " + linkTypes[linkType].name;
        }
      }
      return d.source.name + " -> " + d.target.name + "\nValue: " + d.value + "%" + typeName;
    });

    svg
      .append("rect")
      .attr("width", this.config.width)
      .attr("height", this.config.height)
      .style("fill", "none")
      .style("stroke", this.config.showCanvasBorder ? "red" : "none");

    svg
      .append("rect")
      .attr("x", this.config.padding)
      .attr("y", this.config.padding)
      .attr("width", this.config.width - this.config.padding * 2)
      .attr("height", this.config.height - this.config.padding * 2)
      .style("fill", "none")
      .style("stroke", this.config.showCanvasBorder ? "blue" : "none");

    svg
      .append("rect")
      .attr("x", this.graph.x0)
      .attr("y", this.graph.y0)
      .attr("width", this.graph.x1 - this.graph.x0)
      .attr("height", this.graph.y1 - this.graph.y0)
      .style("fill", "none")
      .style("stroke", this.config.showCanvasBorder ? "green" : "none");

    // Add legend data to graph for external use
    if (linkTypes) {
      this.graph.linkTypes = linkTypes;
    }

    if (this.config.arrows.enabled) {
      let arrowLength = this.config.arrows.length;
      let gapLength = this.config.arrows.gap;
      let headSize = this.config.arrows.headSize;
      let arrowColor = this.config.arrows.color;

      let totalDashArrayLength = arrowLength + gapLength;

      var arrowsG = linkG
        .data(this.graph.links)
        .enter()
        .append("g")
        .attr("class", "g-arrow");

      let arrows = arrowsG
        .append("path")
        .attr("d", (d) => d.path)
        .style("stroke-width", 1)
        .style("stroke", arrowColor)
        .style("stroke-dasharray", arrowLength + "," + gapLength);

      arrows.each(function (arrow) {
        let thisPath = select(this).node();
        let parentG = select(this.parentNode);
        let pathLength = thisPath.getTotalLength();
        let numberOfArrows = Math.ceil(pathLength / totalDashArrayLength);

        // remove the last arrow head if it will overlap the target node
        if (
          (numberOfArrows - 1) * totalDashArrayLength +
            (arrowLength + (headSize + 1)) >
          pathLength
        ) {
          numberOfArrows = numberOfArrows - 1;
        }

        let arrowHeadData = range(numberOfArrows).map(function (d, i) {
          let length = i * totalDashArrayLength + arrowLength;

          let point = thisPath.getPointAtLength(length);
          let previousPoint = thisPath.getPointAtLength(length - 2);

          let rotation = 0;

          if (point.y == previousPoint.y) {
            rotation = point.x < previousPoint.x ? 180 : 0;
          } else if (point.x == previousPoint.x) {
            rotation = point.y < previousPoint.y ? -90 : 90;
          } else {
            let adj = Math.abs(point.x - previousPoint.x);
            let opp = Math.abs(point.y - previousPoint.y);
            let angle = Math.atan(opp / adj) * (180 / Math.PI);
            if (point.x < previousPoint.x) {
              angle = angle + (90 - angle) * 2;
            }
            if (point.y < previousPoint.y) {
              rotation = -angle;
            } else {
              rotation = angle;
            }
          }

          return { x: point.x, y: point.y, rotation: rotation };
        });

        parentG
          .selectAll(".arrow-heads")
          .data(arrowHeadData)
          .enter()
          .append("path")
          .attr("d", function (d) {
            return (
              "M" +
              d.x +
              "," +
              (d.y - headSize / 2) +
              " " +
              "L" +
              (d.x + headSize) +
              "," +
              d.y +
              " " +
              "L" +
              d.x +
              "," +
              (d.y + headSize / 2)
            );
          })
          .attr("class", "arrow-head")
          .attr("transform", function (d) {
            return "rotate(" + d.rotation + "," + d.x + "," + d.y + ")";
          })
          .style("fill", arrowColor);
      });
    }

    const focusAnchor = anchor => {
      const isLink = anchor.parentElement.classList.contains("link-label-group");
      const data = select(anchor).datum();
      const target = isLink
        ? g.selectAll(".sankey-link").filter(l => l === data).node()
        : anchor.parentElement;
      if (!target) return;
      labelSelection.release();
      (isLink ? onLinkEnter : onNodeEnter).call(target, {}, data);
      cancelLabelChanges();
      lockedHoverCallback?.();
      clearChartSelection(svg.node());
      labelSelection.hold();
      commentTarget = target;
    };
    const focusAfterHostClick = (event, anchor) => {
      if (event.button != null && event.button !== 0) return;
      commentHighlights.refresh();
      const selection = svg.node().ownerDocument.defaultView?.getSelection?.();
      const hasComment = commentedAnchors.has(anchor) || linkHasComment(select(anchor).datum());
      // Preserve intentional drag selections for new comments.
      if (!selection?.isCollapsed && !hasComment) return;
      if (hasComment) clearChartSelection(svg.node());
      cancelLabelChanges();
      // The host looks up the Range at the original click coordinates. Apply
      // chart emphasis only after its bubbling handler has opened the thread;
      // link-hover label placement can otherwise move that Range too early.
      queueMicrotask(() => {
        if (!svg.node().isConnected) return;
        commentFocusOwned = false;
        focusAnchor(anchor);
        // On supported hosts, uncommented text still offers the new-comment
        // action. Existing annotations anywhere on this link take precedence.
        if (!hasComment && svg.node().getAttribute("data-comment-highlights") === "available")
          selectCommentText(anchor);
      });
    };
    linkLabels.selectAll("text")
      .on("mouseup", function(event) {
        if (event.button != null && event.button !== 0) return;
        cancelLabelChanges();
      })
      .on("click", function(event, d) {
        if (event.button != null && event.button !== 0) return;
        copyChartText(svg.node(), chartElementText(d, true));
        focusAfterHostClick(event, this);
      });
    commentHighlights = displayCommentHighlights(svg.node(), ({annotated, focused, focusChanged}) => {
      commentedAnchors = annotated;
      focusedCommentAnchor = focused;
      g.selectAll(".sankey-comment-anchor")
        .classed("sankey-commented", function() { return annotated.has(this); });
      if (focusChanged) {
        if (focused) {
          focusAnchor(focused);
          commentFocusOwned = true;
        } else if (commentFocusOwned) {
          commentFocusOwned = false;
          cancelLabelChanges();
          labelSelection.release();
          unlockHover();
          restoreAllToDefault();
        }
      }
      refreshLabelPaint();
    });

    // Percentages must stay above ribbons for hit testing and native text selection.
    linkLabelsG.raise();

    // Fit the painted graph at its original scale. The group bounds are
    // measured before translation and getBBox() excludes the stroke.
    const layer = g.node();
    if (typeof layer.getBBox === "function") {
      try {
        const {width, height} = this.config;
        const box = layer.getBBox();
        if ([box.x, box.y, box.width, box.height, width, height].every(Number.isFinite) &&
            box.width > 0 && box.height > 0 && width > 0 && height > 0) {
          const strokePadding = linksForDraw.reduce((padding, link) =>
            Math.max(padding, (link.width || 0) / 2), 0.5);
          const left = Math.floor(Math.min(0, box.x - strokePadding));
          const right = Math.ceil(Math.max(width, box.x + box.width + strokePadding));
          const viewportWidth = right - left;
          const viewportHeight = Math.max(height, Math.ceil(box.height + 2 * strokePadding));
          const shiftY = (viewportHeight - box.height) / 2 - box.y;
          g.attr("transform", `translate(0,${shiftY})`);
          if (left !== 0 || viewportWidth !== width || viewportHeight !== height) {
            svg.attr("width", viewportWidth).attr("height", viewportHeight)
              .attr("viewBox", `${left} 0 ${viewportWidth} ${viewportHeight}`);
          }
        }
      } catch (error) {
        // An SVG mounted in a hidden container may not have a measurable box.
      }
    }
  }
} // End of draw()

export { SankeyChart };
