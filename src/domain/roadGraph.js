'use strict';

/**
 * ADR-0009: shortest way along the roads of the service area.
 *
 * The roads are a graph: a node is a point on a road, an edge joins two
 * neighbouring points. Dijkstra's algorithm finds the cheapest chain of edges
 * between two nodes. It runs on our own server, so no position leaves FoodGO.
 * Not covered: turn restrictions, traffic and road works.
 */
const MAX_STEP_M = 30; // long straight roads are cut up, so a pin can snap mid-road
const SMALL_ROAD_COST = Object.freeze({ residential: 1.2, living_street: 1.5, service: 1.5 });

/** Distance in metres; flat-earth formula, accurate over a few kilometres. */
function metres(a, b) {
  const rad = Math.PI / 180;
  const x = (b.lng - a.lng) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  const y = (b.lat - a.lat) * rad;
  return Math.hypot(x, y) * 6371000;
}

function buildRoadGraph({ nodes: raw, ways }) {
  const nodes = raw.map(([lat, lng]) => ({ lat: lat / 1e6, lng: lng / 1e6, edges: [] }));

  function connect(a, b, roadClass, oneWay) {
    const length = metres(nodes[a], nodes[b]);
    const cost = length * (SMALL_ROAD_COST[roadClass] || 1);
    nodes[a].edges.push({ to: b, length, cost });
    if (!oneWay) nodes[b].edges.push({ to: a, length, cost });
  }

  function addSegment(a, b, roadClass, oneWay) {
    const parts = Math.max(1, Math.ceil(metres(nodes[a], nodes[b]) / MAX_STEP_M));
    let previous = a;
    for (let i = 1; i < parts; i += 1) {
      const t = i / parts;
      nodes.push({
        lat: nodes[a].lat + (nodes[b].lat - nodes[a].lat) * t,
        lng: nodes[a].lng + (nodes[b].lng - nodes[a].lng) * t,
        edges: [],
      });
      connect(previous, nodes.length - 1, roadClass, oneWay);
      previous = nodes.length - 1;
    }
    connect(previous, b, roadClass, oneWay);
  }

  for (const [roadClass, oneWay, points] of ways) {
    for (let i = 1; i < points.length; i += 1) addSegment(points[i - 1], points[i], roadClass, oneWay === 1);
  }
  return nodes;
}

function nearestNode(nodes, point) {
  let best = { index: -1, distance: Infinity };
  nodes.forEach((node, index) => {
    const distance = metres(node, point);
    if (distance < best.distance) best = { index, distance };
  });
  return best;
}

/** Smallest-cost-first queue (binary heap), so Dijkstra stays fast. */
function createQueue() {
  const heap = [];
  const swap = (i, j) => { [heap[i], heap[j]] = [heap[j], heap[i]]; };
  function push(item) {
    heap.push(item);
    let i = heap.length - 1;
    while (i > 0 && heap[i].cost < heap[(i - 1) >> 1].cost) {
      swap(i, (i - 1) >> 1);
      i = (i - 1) >> 1;
    }
  }
  function sink() {
    let i = 0;
    for (;;) {
      let least = i;
      for (const child of [2 * i + 1, 2 * i + 2]) {
        if (child < heap.length && heap[child].cost < heap[least].cost) least = child;
      }
      if (least === i) return;
      swap(i, least);
      i = least;
    }
  }
  function pop() {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length > 0) {
      heap[0] = last;
      sink();
    }
    return top;
  }
  return { push, pop, get size() { return heap.length; } };
}

/** Dijkstra: node indexes from start to goal, or null when no road joins them. */
function shortestPath(nodes, start, goal) {
  const costs = new Map([[start, 0]]);
  const cameFrom = new Map();
  const queue = createQueue();
  queue.push({ node: start, cost: 0 });
  while (queue.size > 0) {
    const { node, cost } = queue.pop();
    if (node === goal) break;
    if (cost > costs.get(node)) continue; // an older, worse entry
    for (const edge of nodes[node].edges) {
      const next = cost + edge.cost;
      if (next < (costs.get(edge.to) ?? Infinity)) {
        costs.set(edge.to, next);
        cameFrom.set(edge.to, node);
        queue.push({ node: edge.to, cost: next });
      }
    }
  }
  if (!costs.has(goal)) return null;
  const path = [goal];
  while (path[0] !== start) path.unshift(cameFrom.get(path[0]));
  return path;
}

/**
 * Route between two points: { distanceKm, path } where path is a list of
 * [lat, lng] starting and ending exactly at the two points. Null when a point
 * is more than `maxSnapM` metres from any known road.
 */
function findRoadRoute(nodes, from, to, { maxSnapM = 250 } = {}) {
  const start = nearestNode(nodes, from);
  const goal = nearestNode(nodes, to);
  if (start.distance > maxSnapM || goal.distance > maxSnapM) return null;
  const indexes = shortestPath(nodes, start.index, goal.index);
  if (!indexes) return null;
  const points = [from, ...indexes.map((i) => nodes[i]), to];
  let total = 0;
  for (let i = 1; i < points.length; i += 1) total += metres(points[i - 1], points[i]);
  return { distanceKm: total / 1000, path: points.map((p) => [p.lat, p.lng]) };
}

module.exports = { buildRoadGraph, findRoadRoute, shortestPath, nearestNode, metres };
