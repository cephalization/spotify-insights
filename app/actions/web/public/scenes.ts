// Scenes: groups of artists that belong together in your listening, found from the artist web itself
// (Spotify no longer reports genres). Louvain community detection: move each artist to the
// neighbouring group that most raises modularity, then treat each group as one node and repeat.
// Deterministic for a given graph (fixed visiting order, no randomness).

export interface WeightedEdge {
  a: number
  b: number
  weight: number
}

/** Community per node, numbered 0.. by descending size. */
export function detectScenes(nodeCount: number, edges: WeightedEdge[]): number[] {
  let membership = Array.from({ length: nodeCount }, (_, i) => i)
  let graph = toAdjacency(nodeCount, edges)

  for (let level = 0; level < 10; level++) {
    let community = localMoving(graph)
    let { renumbered, count } = renumber(community)
    if (count === graph.length) break
    membership = membership.map((c) => renumbered[c]!)
    graph = aggregate(graph, renumbered, count)
  }
  return bySize(membership)
}

type Adjacency = Map<number, number>[]

function toAdjacency(n: number, edges: WeightedEdge[]): Adjacency {
  let graph: Adjacency = Array.from({ length: n }, () => new Map())
  for (let { a, b, weight } of edges) {
    if (weight <= 0 || a === b) continue
    graph[a]!.set(b, (graph[a]!.get(b) ?? 0) + weight)
    graph[b]!.set(a, (graph[b]!.get(a) ?? 0) + weight)
  }
  return graph
}

function localMoving(graph: Adjacency): number[] {
  let n = graph.length
  let community = Array.from({ length: n }, (_, i) => i)
  // A node's degree counts its self-loop (an aggregated group's inner weight) twice.
  let degree = graph.map((neighbors, i) => {
    let sum = 0
    for (let [j, w] of neighbors) sum += j === i ? 2 * w : w
    return sum
  })
  let total = degree.reduce((sum, d) => sum + d, 0)
  if (total === 0) return community
  let communityDegree = [...degree]

  for (let pass = 0; pass < 30; pass++) {
    let moved = false
    for (let i = 0; i < n; i++) {
      let own = community[i]!
      let toCommunity = new Map<number, number>()
      for (let [j, w] of graph[i]!) {
        if (j === i) continue
        toCommunity.set(community[j]!, (toCommunity.get(community[j]!) ?? 0) + w)
      }
      communityDegree[own]! -= degree[i]!
      let best = own
      let bestGain = (toCommunity.get(own) ?? 0) - (communityDegree[own]! * degree[i]!) / total
      for (let [c, w] of toCommunity) {
        let gain = w - (communityDegree[c]! * degree[i]!) / total
        if (gain > bestGain + 1e-12 || (Math.abs(gain - bestGain) <= 1e-12 && c < best && gain > 0)) {
          best = c
          bestGain = gain
        }
      }
      communityDegree[best]! += degree[i]!
      if (best !== own) {
        community[i] = best
        moved = true
      }
    }
    if (!moved) break
  }
  return community
}

function renumber(community: number[]) {
  let ids = new Map<number, number>()
  let renumbered = community.map((c) => {
    if (!ids.has(c)) ids.set(c, ids.size)
    return ids.get(c)!
  })
  return { renumbered, count: ids.size }
}

function aggregate(graph: Adjacency, community: number[], count: number): Adjacency {
  let next: Adjacency = Array.from({ length: count }, () => new Map())
  for (let i = 0; i < graph.length; i++) {
    for (let [j, w] of graph[i]!) {
      let ci = community[i]!
      let cj = community[j]!
      // Each undirected edge is seen from both ends; inner edges become half a self-loop each time.
      next[ci]!.set(cj, (next[ci]!.get(cj) ?? 0) + (ci === cj && i !== j ? w / 2 : w))
    }
  }
  return next
}

function bySize(membership: number[]): number[] {
  let sizes = new Map<number, number>()
  for (let c of membership) sizes.set(c, (sizes.get(c) ?? 0) + 1)
  let order = [...sizes.entries()].sort((p, q) => q[1] - p[1] || p[0] - q[0]).map(([c]) => c)
  let rank = new Map(order.map((c, i) => [c, i]))
  return membership.map((c) => rank.get(c)!)
}

/** Points of the convex hull, counter-clockwise (Andrew's monotone chain). */
export function convexHull(points: [number, number][]): [number, number][] {
  if (points.length < 3) return points
  let sorted = [...points].sort((p, q) => p[0] - q[0] || p[1] - q[1])
  let cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  let lower: [number, number][] = []
  for (let p of sorted) {
    while (lower.length >= 2 && cross(lower.at(-2)!, lower.at(-1)!, p) <= 0) lower.pop()
    lower.push(p)
  }
  let upper: [number, number][] = []
  for (let p of sorted.reverse()) {
    while (upper.length >= 2 && cross(upper.at(-2)!, upper.at(-1)!, p) <= 0) upper.pop()
    upper.push(p)
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)]
}
