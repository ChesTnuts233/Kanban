(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OrthogonalRouter = api;
})(typeof globalThis === 'object' ? globalThis : this, () => {
  'use strict';

  const NODE_WIDTH = 184;
  const DEFAULT_HEIGHT = 44;
  const STUB_LEN = 22;
  const NODE_PAD = 8;

  function pointsToPath(points) {
    if (!points.length) return '';
    let d = 'M ' + Math.round(points[0][0]) + ' ' + Math.round(points[0][1]);
    for (let i = 1; i < points.length; i++) {
      d += ' L ' + Math.round(points[i][0]) + ' ' + Math.round(points[i][1]);
    }
    return d;
  }

  function simplifyOrthogonal(rawPoints) {
    if (rawPoints.length <= 2) return rawPoints.map(p => [Math.round(p[0]), Math.round(p[1])]);
    const pts = [];
    for (const [rx, ry] of rawPoints) {
      const x = Math.round(rx), y = Math.round(ry);
      if (pts.length && pts.at(-1)[0] === x && pts.at(-1)[1] === y) continue;
      pts.push([x, y]);
      while (pts.length >= 3) {
        const [ax, ay] = pts.at(-3);
        const [bx, by] = pts.at(-2);
        const [cx, cy] = pts.at(-1);
        if ((ax === bx && bx === cx) || (ay === by && by === cy)) {
          pts.splice(pts.length - 2, 1);
        } else {
          break;
        }
      }
    }
    return pts;
  }

  function polySegments(points) {
    const segs = [];
    for (let i = 0; i < points.length - 1; i++) {
      const [x1, y1] = points[i];
      const [x2, y2] = points[i + 1];
      if (x1 === x2 && y1 === y2) continue;
      segs.push({
        horiz: y1 === y2,
        x1: Math.min(x1, x2),
        x2: Math.max(x1, x2),
        y1: Math.min(y1, y2),
        y2: Math.max(y1, y2),
        sx: x1,
        sy: y1,
        ex: x2,
        ey: y2
      });
    }
    return segs;
  }

  function segIntersectsBox(seg, box) {
    if (seg.horiz) {
      return seg.y1 > box.y1 && seg.y1 < box.y2 && seg.x2 > box.x1 && seg.x1 < box.x2;
    }
    return seg.x1 > box.x1 && seg.x1 < box.x2 && seg.y2 > box.y1 && seg.y1 < box.y2;
  }

  function segmentsCross(a, b) {
    if (a.horiz === b.horiz) return false;
    const h = a.horiz ? a : b;
    const v = a.horiz ? b : a;
    return v.x1 > h.x1 && v.x1 < h.x2 && h.y1 > v.y1 && h.y1 < v.y2;
  }

  function segmentsParallelClose(a, b, minDist) {
    if (a.horiz !== b.horiz) return false;
    if (a.horiz) {
      if (Math.abs(a.y1 - b.y1) >= minDist) return false;
      return Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1) > 1;
    }
    if (Math.abs(a.x1 - b.x1) >= minDist) return false;
    return Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1) > 1;
  }

  function bestLabelAnchor(points) {
    if (points.length < 2) return { mx: points[0]?.[0] || 0, my: points[0]?.[1] || 0 };
    let bestIdx = 0;
    let bestScore = -1;
    for (let i = 0; i < points.length - 1; i++) {
      const [x1, y1] = points[i];
      const [x2, y2] = points[i + 1];
      const len = Math.abs(x2 - x1) + Math.abs(y2 - y1);
      // Prefer horizontal segments slightly for horizontal text readability, skip tiny end stubs
      const isStub = i === 0 || i === points.length - 2;
      const horizBonus = y1 === y2 ? 1.35 : 1.0;
      const stubFactor = isStub && points.length > 2 ? 0.35 : 1.0;
      const score = len * horizBonus * stubFactor;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    const [x1, y1] = points[bestIdx];
    const [x2, y2] = points[bestIdx + 1];
    const isHoriz = y1 === y2;
    return {
      mx: Math.round((x1 + x2) / 2),
      my: Math.round((y1 + y2) / 2 + (isHoriz ? -7 : 4))
    };
  }

  // Min-heap for fast Dijkstra
  class MinHeap {
    constructor() { this.a = []; }
    get size() { return this.a.length; }
    push(cost, state) {
      const a = this.a;
      let i = a.length;
      a.push({ cost, state });
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (a[p].cost <= cost) break;
        a[i] = a[p];
        i = p;
      }
      a[i] = { cost, state };
    }
    pop() {
      const a = this.a;
      const top = a[0];
      const last = a.pop();
      if (a.length > 0) {
        let i = 0;
        const n = a.length;
        while (true) {
          let l = (i << 1) + 1;
          if (l >= n) break;
          const r = l + 1;
          if (r < n && a[r].cost < a[l].cost) l = r;
          if (last.cost <= a[l].cost) break;
          a[i] = a[l];
          i = l;
        }
        a[i] = last;
      }
      return top;
    }
  }

  function buildNodeRects(nodes, getHeight) {
    const rects = new Map();
    for (const n of nodes) {
      const h = Math.max(32, Number(getHeight?.(n.id)) || DEFAULT_HEIGHT);
      const x = Math.round(n.x);
      const y = Math.round(n.y);
      rects.set(n.id, {
        id: n.id,
        x,
        y,
        w: NODE_WIDTH,
        h,
        right: x + NODE_WIDTH,
        bottom: y + h,
        cx: Math.round(x + NODE_WIDTH / 2),
        cy: Math.round(y + h / 2)
      });
    }
    return rects;
  }

  function routeBranches(nodes, rects) {
    const byId = new Map(nodes.map(n => [n.id, n]));
    const groups = new Map();
    for (const n of nodes) {
      if (!n.parentId || !rects.has(n.id) || !rects.has(n.parentId)) continue;
      const pRect = rects.get(n.parentId);
      const cRect = rects.get(n.id);
      const side = cRect.cx < pRect.cx ? 'left' : 'right';
      const key = n.parentId + ':' + side;
      if (!groups.has(key)) groups.set(key, { parent: byId.get(n.parentId), side, kids: [] });
      groups.get(key).kids.push(n);
    }

    const branchPaths = [];
    const branchSegSet = new Map();
    const corridorBoxes = [];
    const busyFaces = new Map(); // nodeId -> Set<'left'|'right'|'top'|'bottom'>
    const markFace = (id, face) => {
      if (!busyFaces.has(id)) busyFaces.set(id, new Set());
      busyFaces.get(id).add(face);
    };

    for (const { parent, side, kids } of groups.values()) {
      const pRect = rects.get(parent.id);
      if (side === 'right') {
        const minChildLeft = Math.min(...kids.map(k => rects.get(k.id).x));
        const gap = minChildLeft - pRect.right;
        if (gap >= 24) {
          markFace(parent.id, 'right');
          const busX = Math.round(pRect.right + Math.min(44, Math.max(14, gap * 0.52)));
          let minY = pRect.cy, maxY = pRect.cy, maxChildX = minChildLeft;
          for (const k of kids) {
            markFace(k.id, 'left');
            const cRect = rects.get(k.id);
            minY = Math.min(minY, cRect.y);
            maxY = Math.max(maxY, cRect.bottom);
            maxChildX = Math.max(maxChildX, cRect.x);
            const pts = simplifyOrthogonal(
              Math.abs(pRect.cy - cRect.cy) <= 1
                ? [[pRect.right, pRect.cy], [cRect.x, cRect.cy]]
                : [[pRect.right, pRect.cy], [busX, pRect.cy], [busX, cRect.cy], [cRect.x, cRect.cy]]
            );
            branchPaths.push({ childId: k.id, parentId: parent.id, points: pts, d: pointsToPath(pts) });
            for (const s of polySegments(pts)) {
              branchSegSet.set(`${s.horiz}:${s.x1}:${s.y1}:${s.x2}:${s.y2}`, s);
            }
          }
          corridorBoxes.push({
            x1: pRect.right - 2,
            x2: maxChildX + 2,
            y1: minY - 6,
            y2: maxY + 6
          });
          continue;
        }
      } else {
        const maxChildRight = Math.max(...kids.map(k => rects.get(k.id).right));
        const gap = pRect.x - maxChildRight;
        if (gap >= 24) {
          markFace(parent.id, 'left');
          const busX = Math.round(pRect.x - Math.min(44, Math.max(14, gap * 0.52)));
          let minY = pRect.cy, maxY = pRect.cy, minChildX = maxChildRight;
          for (const k of kids) {
            markFace(k.id, 'right');
            const cRect = rects.get(k.id);
            minY = Math.min(minY, cRect.y);
            maxY = Math.max(maxY, cRect.bottom);
            minChildX = Math.min(minChildX, cRect.right);
            const pts = simplifyOrthogonal(
              Math.abs(pRect.cy - cRect.cy) <= 1
                ? [[pRect.x, pRect.cy], [cRect.right, cRect.cy]]
                : [[pRect.x, pRect.cy], [busX, pRect.cy], [busX, cRect.cy], [cRect.right, cRect.cy]]
            );
            branchPaths.push({ childId: k.id, parentId: parent.id, points: pts, d: pointsToPath(pts) });
            for (const s of polySegments(pts)) {
              branchSegSet.set(`${s.horiz}:${s.x1}:${s.y1}:${s.x2}:${s.y2}`, s);
            }
          }
          corridorBoxes.push({
            x1: minChildX - 2,
            x2: pRect.x + 2,
            y1: minY - 6,
            y2: maxY + 6
          });
          continue;
        }
      }

      // Fallback when child is stacked vertically above/below parent
      for (const k of kids) {
        const cRect = rects.get(k.id);
        const below = cRect.cy >= pRect.cy;
        markFace(parent.id, below ? 'bottom' : 'top');
        markFace(k.id, below ? 'top' : 'bottom');
        const sy = below ? pRect.bottom : pRect.y;
        const ey = below ? cRect.y : cRect.bottom;
        const midY = Math.round((sy + ey) / 2);
        const pts = simplifyOrthogonal([[pRect.cx, sy], [pRect.cx, midY], [cRect.cx, midY], [cRect.cx, ey]]);
        branchPaths.push({ childId: k.id, parentId: parent.id, points: pts, d: pointsToPath(pts) });
        for (const s of polySegments(pts)) {
          branchSegSet.set(`${s.horiz}:${s.x1}:${s.y1}:${s.x2}:${s.y2}`, s);
        }
      }
    }

    return {
      branchPaths,
      branchSegments: [...branchSegSet.values()],
      corridorBoxes,
      busyFaces
    };
  }

  function candidatePortsForNode(rect, busySet, usedSlots, paddedObstacles) {
    const candidates = [];
    const vOffsets = [0, -13, 13];
    const hOffsets = [0, -34, 34];

    const tryAdd = (face, px, py, sx, sy, initDir, slotOffset) => {
      const slotKey = `${rect.id}:${face}:${slotOffset}`;
      if (usedSlots.has(slotKey)) return;
      const stubSeg = polySegments([[px, py], [sx, sy]])[0];
      // Reject stub if its endpoint lands inside another node's padded obstacle box
      for (const obs of paddedObstacles) {
        if (obs.id === rect.id) continue;
        if (segIntersectsBox(stubSeg, obs) || (sx > obs.x1 && sx < obs.x2 && sy > obs.y1 && sy < obs.y2)) {
          return;
        }
      }
      const faceBusy = busySet?.has(face) ? 4500 : 0;
      const vertFacePenalty = (face === 'top' || face === 'bottom') ? 90 : 0;
      const offsetPenalty = slotOffset === 0 ? 0 : 6;
      candidates.push({
        slotKey,
        face,
        px: Math.round(px),
        py: Math.round(py),
        sx: Math.round(sx),
        sy: Math.round(sy),
        initDir,
        stubSeg,
        basePenalty: faceBusy + vertFacePenalty + offsetPenalty
      });
    };

    // Directions: 0 = E (+x), 1 = W (-x), 2 = S (+y), 3 = N (-y)
    for (const dy of vOffsets) {
      const py = Math.max(rect.y + 7, Math.min(rect.bottom - 7, rect.cy + dy));
      tryAdd('right', rect.right, py, rect.right + STUB_LEN, py, 0, dy);
      tryAdd('left', rect.x, py, rect.x - STUB_LEN, py, 1, dy);
    }
    for (const dx of hOffsets) {
      const px = Math.max(rect.x + 18, Math.min(rect.right - 18, rect.cx + dx));
      tryAdd('bottom', px, rect.bottom, px, rect.bottom + STUB_LEN, 2, dx);
      tryAdd('top', px, rect.y, px, rect.y - STUB_LEN, 3, dx);
    }
    return candidates;
  }

  function compactCoords(rawValues, requiredSet, minGap = 9) {
    const sorted = [...new Set(rawValues.map(v => Math.round(v)))].sort((a, b) => a - b);
    const out = [];
    for (const v of sorted) {
      if (requiredSet.has(v)) {
        if (out.length && !requiredSet.has(out.at(-1)) && Math.abs(v - out.at(-1)) < minGap) {
          out[out.length - 1] = v;
        } else {
          out.push(v);
        }
      } else if (!out.length || Math.abs(v - out.at(-1)) >= minGap) {
        out.push(v);
      }
    }
    return out;
  }

  function routeSingleRelationship(aRect, bRect, paddedObstacles, branchSegments, corridorBoxes, routedRelSegments, busyFaces, usedSlots) {
    const srcPorts = candidatePortsForNode(aRect, busyFaces.get(aRect.id), usedSlots, paddedObstacles);
    const dstPorts = candidatePortsForNode(bRect, busyFaces.get(bRect.id), usedSlots, paddedObstacles);

    if (!srcPorts.length || !dstPorts.length) {
      const sx = aRect.cx <= bRect.cx ? aRect.right : aRect.x;
      const ex = aRect.cx <= bRect.cx ? bRect.x : bRect.right;
      const midX = Math.round((sx + ex) / 2);
      return simplifyOrthogonal([[sx, aRect.cy], [midX, aRect.cy], [midX, bRect.cy], [ex, bRect.cy]]);
    }

    const reqX = new Set();
    const reqY = new Set();
    for (const p of [...srcPorts, ...dstPorts]) {
      reqX.add(p.sx);
      reqY.add(p.sy);
    }

    const rawX = [...reqX];
    const rawY = [...reqY];

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const obs of paddedObstacles) {
      const left = obs.x1 + NODE_PAD;
      const right = obs.x2 - NODE_PAD;
      const top = obs.y1 + NODE_PAD;
      const bottom = obs.y2 - NODE_PAD;
      minX = Math.min(minX, left);
      maxX = Math.max(maxX, right);
      minY = Math.min(minY, top);
      maxY = Math.max(maxY, bottom);
      rawX.push(left - 22, left - 44, left - 66, right + 22, right + 44, right + 66);
      rawY.push(top - 20, bottom + 20);
    }

    // Perimeter highway lanes (4 parallel non-overlapping tracks on each outer side)
    for (let k = 1; k <= 4; k++) {
      rawX.push(minX - 22 * k - 4, maxX + 22 * k + 4);
      rawY.push(minY - 22 * k - 6, maxY + 22 * k + 6);
    }

    // Horizontal & vertical gap midpoints between adjacent obstacles
    const sortedTops = [...paddedObstacles].sort((u, v) => u.y1 - v.y1);
    for (let i = 0; i < sortedTops.length - 1; i++) {
      const gap = (sortedTops[i + 1].y1 + NODE_PAD) - (sortedTops[i].y2 - NODE_PAD);
      if (gap >= 22) rawY.push(Math.round(((sortedTops[i].y2 - NODE_PAD) + (sortedTops[i + 1].y1 + NODE_PAD)) / 2));
    }
    const sortedLefts = [...paddedObstacles].sort((u, v) => u.x1 - v.x1);
    for (let i = 0; i < sortedLefts.length - 1; i++) {
      const gap = (sortedLefts[i + 1].x1 + NODE_PAD) - (sortedLefts[i].x2 - NODE_PAD);
      if (gap >= 28) rawX.push(Math.round(((sortedLefts[i].x2 - NODE_PAD) + (sortedLefts[i + 1].x1 + NODE_PAD)) / 2));
    }

    const xs = compactCoords(rawX, reqX, 9);
    const ys = compactCoords(rawY, reqY, 9);
    const nx = xs.length;
    const ny = ys.length;
    const xIdx = new Map(xs.map((v, i) => [v, i]));
    const yIdx = new Map(ys.map((v, i) => [v, i]));

    const stepCostCache = new Map();
    function evalSegmentPenalty(x1, y1, x2, y2) {
      const key = `${x1},${y1},${x2},${y2}`;
      const cached = stepCostCache.get(key);
      if (cached !== undefined) return cached;
      const seg = polySegments([[x1, y1], [x2, y2]])[0];
      const len = Math.abs(x2 - x1) + Math.abs(y2 - y1);
      let penalty = len;

      for (const obs of paddedObstacles) {
        if (segIntersectsBox(seg, obs)) {
          penalty += 1000000;
          break;
        }
      }
      if (penalty < 1000000) {
        const mx = (x1 + x2) / 2;
        const my = (y1 + y2) / 2;
        for (const corr of corridorBoxes) {
          if (mx > corr.x1 && mx < corr.x2 && my > corr.y1 && my < corr.y2) {
            penalty += 2200 + len * 14;
            break;
          }
        }
        for (const br of branchSegments) {
          if (segmentsCross(seg, br)) penalty += 28000;
          else if (segmentsParallelClose(seg, br, 10)) penalty += 36000;
        }
        for (const rel of routedRelSegments) {
          if (segmentsCross(seg, rel)) penalty += 34000;
          else if (segmentsParallelClose(seg, rel, 11)) penalty += 85000;
        }
      }
      stepCostCache.set(key, penalty);
      return penalty;
    }

    function stubPenalty(stubSeg) {
      let p = 0;
      for (const br of branchSegments) {
        if (segmentsCross(stubSeg, br)) p += 28000;
        else if (segmentsParallelClose(stubSeg, br, 8)) p += 20000;
      }
      for (const rel of routedRelSegments) {
        if (segmentsCross(stubSeg, rel)) p += 34000;
        else if (segmentsParallelClose(stubSeg, rel, 10)) p += 65000;
      }
      return p;
    }

    const totalStates = nx * ny * 4;
    const dist = new Float64Array(totalStates);
    dist.fill(Infinity);
    const prev = new Int32Array(totalStates);
    prev.fill(-1);
    const srcIndexForState = new Int16Array(totalStates);
    srcIndexForState.fill(-1);

    const heap = new MinHeap();
    const stateId = (ix, iy, dir) => ((iy * nx + ix) << 2) | dir;

    for (let si = 0; si < srcPorts.length; si++) {
      const sp = srcPorts[si];
      const ix = xIdx.get(sp.sx);
      const iy = yIdx.get(sp.sy);
      if (ix === undefined || iy === undefined) continue;
      const st = stateId(ix, iy, sp.initDir);
      const c = STUB_LEN + sp.basePenalty + stubPenalty(sp.stubSeg);
      if (c < dist[st]) {
        dist[st] = c;
        srcIndexForState[st] = si;
        heap.push(c, st);
      }
    }

    // Target lookup by grid cell (ix, iy) -> list of dstPorts
    const dstByCell = new Map();
    for (let di = 0; di < dstPorts.length; di++) {
      const dp = dstPorts[di];
      const ix = xIdx.get(dp.sx);
      const iy = yIdx.get(dp.sy);
      if (ix === undefined || iy === undefined) continue;
      const cell = iy * nx + ix;
      if (!dstByCell.has(cell)) dstByCell.set(cell, []);
      dstByCell.get(cell).push({ di, dp, pen: STUB_LEN + dp.basePenalty + stubPenalty(dp.stubSeg) });
    }

    const dxStep = [1, -1, 0, 0];
    const dyStep = [0, 0, 1, -1];
    const BEND_COST = 165;

    let bestGoalCost = Infinity;
    let bestEndState = -1;
    let bestDstIdx = -1;

    while (heap.size > 0) {
      const { cost, state } = heap.pop();
      if (cost >= bestGoalCost) break;
      if (cost > dist[state]) continue;

      const dir = state & 3;
      const cell = state >> 2;
      const ix = cell % nx;
      const iy = (cell / nx) | 0;

      const goals = dstByCell.get(cell);
      if (goals) {
        for (const g of goals) {
          // Final approach into target goes from stub (sx,sy) -> port (px,py), which is opposite of dp.initDir
          const inwardDir = g.dp.initDir ^ 1;
          if (dir === (inwardDir ^ 1)) continue; // disallow 180-degree reversal into port
          const extraBend = dir === inwardDir ? 0 : BEND_COST;
          const total = cost + extraBend + g.pen;
          if (total < bestGoalCost) {
            bestGoalCost = total;
            bestEndState = state;
            bestDstIdx = g.di;
          }
        }
      }

      for (let nd = 0; nd < 4; nd++) {
        if ((nd ^ 1) === dir) continue; // no U-turns
        const nix = ix + dxStep[nd];
        const niy = iy + dyStep[nd];
        if (nix < 0 || nix >= nx || niy < 0 || niy >= ny) continue;
        const stepPen = evalSegmentPenalty(xs[ix], ys[iy], xs[nix], ys[niy]);
        const nextCost = cost + (nd === dir ? 0 : BEND_COST) + stepPen;
        if (nextCost >= bestGoalCost) continue;
        const nst = stateId(nix, niy, nd);
        if (nextCost < dist[nst]) {
          dist[nst] = nextCost;
          prev[nst] = state;
          srcIndexForState[nst] = srcIndexForState[state];
          heap.push(nextCost, nst);
        }
      }
    }

    if (bestEndState < 0) {
      const sp = srcPorts[0];
      const dp = dstPorts[0];
      const midX = Math.round((sp.sx + dp.sx) / 2);
      return simplifyOrthogonal([[sp.px, sp.py], [sp.sx, sp.sy], [midX, sp.sy], [midX, dp.sy], [dp.sx, dp.sy], [dp.px, dp.py]]);
    }

    const gridPoints = [];
    let cur = bestEndState;
    let startState = cur;
    while (cur !== -1) {
      startState = cur;
      const cell = cur >> 2;
      const ix = cell % nx;
      const iy = (cell / nx) | 0;
      gridPoints.push([xs[ix], ys[iy]]);
      cur = prev[cur];
    }
    gridPoints.reverse();

    const chosenSrc = srcPorts[srcIndexForState[startState]];
    const chosenDst = dstPorts[bestDstIdx];
    usedSlots.add(chosenSrc.slotKey);
    usedSlots.add(chosenDst.slotKey);

    const fullPoints = simplifyOrthogonal([
      [chosenSrc.px, chosenSrc.py],
      ...gridPoints,
      [chosenDst.px, chosenDst.py]
    ]);
    return fullPoints;
  }

  function routeGhostLine(srcRect, targetPoint) {
    const px = Math.round(targetPoint.x);
    const py = Math.round(targetPoint.y);
    const sx = srcRect.right;
    const sy = srcRect.cy;
    if (px >= sx + 16) {
      const midX = Math.round((sx + px) / 2);
      return pointsToPath(simplifyOrthogonal([[sx, sy], [midX, sy], [midX, py], [px, py]]));
    }
    const detourY = py < sy ? Math.min(srcRect.y - 24, py - 16) : Math.max(srcRect.bottom + 24, py + 16);
    return pointsToPath(simplifyOrthogonal([[sx, sy], [sx + 20, sy], [sx + 20, detourY], [px, detourY], [px, py]]));
  }

  function routeMindmap(nodes, edges, getHeight) {
    const rects = buildNodeRects(nodes, getHeight);
    const { branchPaths, branchSegments, corridorBoxes, busyFaces } = routeBranches(nodes, rects);

    const paddedObstacles = [...rects.values()].map(r => ({
      id: r.id,
      x1: r.x - NODE_PAD,
      y1: r.y - NODE_PAD,
      x2: r.right + NODE_PAD,
      y2: r.bottom + NODE_PAD
    }));

    // Pass 1: measure each edge's natural (uncontested) obstacle-avoiding path length so edges closer to a perimeter/channel route on inner lanes first
    const emptyRel = [];
    const measured = edges
      .filter(e => rects.has(e.source) && rects.has(e.target))
      .map((edge, idx) => {
        const a = rects.get(edge.source);
        const b = rects.get(edge.target);
        const probePts = routeSingleRelationship(a, b, paddedObstacles, branchSegments, corridorBoxes, emptyRel, busyFaces, new Set());
        let pathLen = 0;
        for (let i = 0; i < probePts.length - 1; i++) {
          pathLen += Math.abs(probePts[i + 1][0] - probePts[i][0]) + Math.abs(probePts[i + 1][1] - probePts[i][1]);
        }
        return { edge, idx, pathLen };
      })
      .sort((u, v) => u.pathLen - v.pathLen || u.idx - v.idx);

    const routedRelSegments = [];
    const usedSlots = new Set();
    const relById = new Map();

    for (const { edge } of measured) {
      const aRect = rects.get(edge.source);
      const bRect = rects.get(edge.target);
      const points = routeSingleRelationship(
        aRect,
        bRect,
        paddedObstacles,
        branchSegments,
        corridorBoxes,
        routedRelSegments,
        busyFaces,
        usedSlots
      );
      for (const seg of polySegments(points)) {
        routedRelSegments.push(seg);
      }
      const { mx, my } = bestLabelAnchor(points);
      relById.set(edge.id, {
        id: edge.id,
        source: edge.source,
        target: edge.target,
        points,
        d: pointsToPath(points),
        mx,
        my
      });
    }

    const relationshipPaths = edges
      .filter(e => relById.has(e.id))
      .map(e => relById.get(e.id));

    return {
      rects,
      branchPaths,
      relationshipPaths
    };
  }

  return {
    NODE_WIDTH,
    pointsToPath,
    simplifyOrthogonal,
    polySegments,
    segIntersectsBox,
    segmentsCross,
    routeMindmap,
    routeGhostLine
  };
});
