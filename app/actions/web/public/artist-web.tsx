import { clientEntry, on, ref, type Handle } from 'remix/component'

import type { ArtistWeb, WebEdge, WebLayer, WebNode } from '../../../lib/artist-web.ts'
import { routes } from '../../../routes.ts'
import { convexHull, detectScenes } from './scenes.ts'

// The artist web, drawn on a canvas with a small force simulation (no dependencies): artists repel,
// connections pull. The server sends every connection with a score per layer; the browser combines
// the enabled layers, keeps each artist's strongest few as springs, and lays them out.

export const LAYERS: { key: WebLayer; label: string; hint: string; on: boolean }[] = [
  { key: 'sessions', label: 'Back to back', hint: 'Played one right after the other', on: true },
  { key: 'playlists', label: 'Your playlists', hint: 'Together on playlists you made', on: true },
  { key: 'features', label: 'Collaborations', hint: 'Credited on the same song', on: true },
  { key: 'sources', label: 'Same sources', hint: "Played from the same playlists, mixes and radio that aren't yours", on: true },
  { key: 'discovered', label: 'Found together', hint: 'First heard on the same day', on: false },
]

/** Springs per artist: enough to place it among its people, few enough to stay readable. */
const LINKS_PER_NODE = 4
/** Neighbours per artist that count towards its scene. */
const SCENE_LINKS = 6
/** Smaller groups aren't drawn as scenes. */
const MIN_SCENE = 3
/** How far a scene's shaded area reaches past its artists, in world units. */
const SCENE_PAD = 30
const REPLAY_STEP_MS = 1100
/** Lines drawn from a focused artist, beyond any strong ones. */
const FOCUS_LINES = 12
const PRESETTLE_TICKS = 260
const ALPHA_DECAY = 1 - Math.pow(0.001, 1 / 320)
const VELOCITY_DECAY = 0.55
const MIN_ZOOM = 0.15
const MAX_ZOOM = 6

// ---- shared text helpers (also used by the server-rendered table) --------------------------------

export function pluralize(count: number, one: string, many = `${one}s`) {
  return `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`
}

function listNames(names: string[], count: number) {
  let shown = names.map((name) => `“${name}”`).join(', ')
  return count > names.length ? `${shown} and ${count - names.length} more` : shown
}

/** Why two artists are connected, one sentence per layer, from `from`'s point of view. */
export function describeEdge(edge: WebEdge, nodes: WebNode[], from: number, layers: ReadonlySet<WebLayer>): string[] {
  let other = edge.a === from ? edge.b : edge.a
  let me = nodes[from]!.name
  let them = nodes[other]!.name
  let lines: string[] = []
  if (edge.sessions && layers.has('sessions')) {
    let out = edge.a === from ? edge.sessions.ab : edge.sessions.ba
    let back = edge.a === from ? edge.sessions.ba : edge.sessions.ab
    lines.push(
      out && back
        ? `${me} → ${them} ${pluralize(out, 'time')}, and back ${pluralize(back, 'time')}`
        : out
          ? `${me} → ${them} ${pluralize(out, 'time')}`
          : `${them} → ${me} ${pluralize(back, 'time')}`,
    )
  }
  if (edge.playlists && layers.has('playlists')) {
    lines.push(`On ${pluralize(edge.playlists.count, 'playlist')} of yours: ${listNames(edge.playlists.names, edge.playlists.count)}`)
  }
  if (edge.features && layers.has('features')) {
    lines.push(`${edge.features.count === 1 ? 'On a song together' : `On ${edge.features.count} songs together`}: ${listNames(edge.features.names, edge.features.count)}`)
  }
  if (edge.sources && layers.has('sources')) {
    lines.push(`Both played from ${listNames(edge.sources.names, edge.sources.count)}`)
  }
  if (edge.discovered && layers.has('discovered')) {
    lines.push(`Both first heard on ${formatDay(edge.discovered.day)}`)
  }
  return lines
}

/** A YYYY-MM-DD day as "3 Mar 2021", the same on the server and in any browser. */
export function formatDay(day: string) {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

export function edgeWeight(edge: WebEdge, layers: ReadonlySet<WebLayer>) {
  return (
    (layers.has('sessions') ? (edge.sessions?.score ?? 0) : 0) +
    (layers.has('playlists') ? (edge.playlists?.score ?? 0) : 0) +
    (layers.has('sources') ? (edge.sources?.score ?? 0) : 0) +
    (layers.has('features') ? (edge.features?.score ?? 0) : 0) +
    (layers.has('discovered') ? (edge.discovered?.score ?? 0) : 0)
  )
}

function year(ms: number) {
  return new Date(ms).getFullYear()
}

/** Discovery year, one hue: older artists sit darker, recent finds glow. */
function yearColor(t: number, alpha = 1) {
  let l = 0.55 + 0.37 * t
  let c = 0.1 + 0.1 * t
  return `oklch(${l.toFixed(3)} ${c.toFixed(3)} 150 / ${alpha})`
}

// ---- the island ---------------------------------------------------------------------------------

export interface ArtistWebViewProps {
  web: ArtistWeb
  size: number
  sizes: readonly number[]
  initialArtist: string | null
}

interface Link {
  edge: WebEdge
  weight: number
  /** 0..1 against the strongest visible link. */
  norm: number
}

export const ArtistWebView = clientEntry(import.meta.url, function ArtistWebView(handle: Handle<ArtistWebViewProps>) {
  let { web } = handle.props
  let nodes = web.nodes
  let n = nodes.length
  let layers = new Set<WebLayer>(LAYERS.filter((layer) => layer.on && web.totals[layer.key] > 0).map((layer) => layer.key))
  if (layers.size === 0) for (let layer of LAYERS) if (web.totals[layer.key] > 0) layers.add(layer.key)

  // Discovery years for color.
  let years = nodes.map((node) => year(node.firstPlayed))
  let minYear = Math.min(...years)
  let maxYear = Math.max(...years)
  let yearT = years.map((y) => (maxYear === minYear ? 1 : (y - minYear) / (maxYear - minYear)))
  let maxPlays = Math.max(1, ...nodes.map((node) => node.plays))
  let sizeFor = (plays: number) => 5 + 19 * Math.sqrt(plays / maxPlays)
  let radius = nodes.map((node) => sizeFor(node.plays))

  // The replay: which year the web is shown as of (null: today), and each artist's plays so far by then.
  let replayYear: number | null = null
  let replayTimer: ReturnType<typeof setTimeout> | undefined
  let cumulative = nodes.map((node) => {
    let sum = 0
    return node.years.map((plays) => (sum += plays))
  })
  let visible = (i: number) => replayYear === null || years[i]! <= replayYear
  let drawRadius = (i: number) =>
    replayYear === null ? radius[i]! : sizeFor(cumulative[i]![Math.min(replayYear - web.years.first, cumulative[i]!.length - 1)] ?? 0)

  // Scenes (see scenes.ts), recomputed with the layers.
  let showScenes = true
  let scene: number[] = []
  let sceneNames: string[] = []
  let sceneSizes: number[] = []

  // Simulation state, in world units.
  let x = new Float64Array(n)
  let y = new Float64Array(n)
  let vx = new Float64Array(n)
  let vy = new Float64Array(n)
  let fixed: number | null = null
  let alpha = 1
  // Deterministic start (a sunflower spiral, biggest in the middle) so the layout is the same each visit.
  for (let i = 0; i < n; i++) {
    let angle = i * 2.399963
    let r = 18 * Math.sqrt(i + 0.5)
    x[i] = Math.cos(angle) * r
    y[i] = Math.sin(angle) * r
  }

  let links: Link[] = []
  /** Every connection of each artist under the enabled layers, strongest first (for the panel). */
  let neighbors: { edge: WebEdge; other: number; weight: number }[][] = []

  function rebuild() {
    neighbors = Array.from({ length: n }, () => [])
    for (let edge of web.edges) {
      let weight = edgeWeight(edge, layers)
      if (weight <= 0) continue
      neighbors[edge.a]!.push({ edge, other: edge.b, weight })
      neighbors[edge.b]!.push({ edge, other: edge.a, weight })
    }
    for (let list of neighbors) list.sort((p, q) => q.weight - p.weight)
    let chosen = new Set<WebEdge>()
    for (let list of neighbors) for (let item of list.slice(0, LINKS_PER_NODE)) chosen.add(item.edge)
    let strongest = Math.max(0, ...[...chosen].map((edge) => edgeWeight(edge, layers)))
    links = [...chosen].map((edge) => {
      let weight = edgeWeight(edge, layers)
      return { edge, weight, norm: strongest ? Math.sqrt(weight / strongest) : 0 }
    })

    let sceneEdges = new Set<WebEdge>()
    for (let list of neighbors) for (let item of list.slice(0, SCENE_LINKS)) sceneEdges.add(item.edge)
    scene = detectScenes(
      n,
      [...sceneEdges].map((edge) => ({ a: edge.a, b: edge.b, weight: edgeWeight(edge, layers) })),
    )
    let count = Math.max(0, ...scene) + 1
    sceneSizes = Array.from({ length: count }, () => 0)
    sceneNames = Array.from({ length: count }, () => '')
    // Nodes are ordered by plays, so a scene's first two members are its best known.
    let named = Array.from({ length: count }, () => [] as string[])
    for (let i = 0; i < n; i++) {
      sceneSizes[scene[i]!]!++
      if (named[scene[i]!]!.length < 2) named[scene[i]!]!.push(nodes[i]!.name)
    }
    sceneNames = named.map((names) => names.join(' · '))
  }

  function tick() {
    alpha += (0 - alpha) * ALPHA_DECAY
    // Repulsion (and collision), all pairs: a few hundred artists is cheap enough.
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        let dx = x[j]! - x[i]!
        let dy = y[j]! - y[i]!
        let d2 = dx * dx + dy * dy || 0.01
        let d = Math.sqrt(d2)
        let f = (-700 * alpha) / d2
        // Room for a label between neighbours, not just for the dots.
        let gap = radius[i]! + radius[j]! + 22 - d
        if (gap > 0) f -= (gap / d) * 0.5
        vx[i]! += dx * f
        vy[i]! += dy * f
        vx[j]! -= dx * f
        vy[j]! -= dy * f
      }
    }
    for (let link of links) {
      let { a, b } = link.edge
      let dx = x[b]! - x[a]!
      let dy = y[b]! - y[a]!
      let d = Math.sqrt(dx * dx + dy * dy) || 0.01
      let rest = radius[a]! + radius[b]! + 50 + 140 * (1 - link.norm)
      let k = ((d - rest) / d) * (0.03 + 0.12 * link.norm) * alpha
      vx[a]! += dx * k
      vy[a]! += dy * k
      vx[b]! -= dx * k
      vy[b]! -= dy * k
    }
    for (let i = 0; i < n; i++) {
      // A gentle pull to the middle keeps loners from drifting off; stronger vertically, so the
      // web spreads out to fit a wide screen.
      vx[i]! -= x[i]! * 0.022 * alpha
      vy[i]! -= y[i]! * 0.05 * alpha
      if (i === fixed) {
        vx[i] = vy[i] = 0
        continue
      }
      vx[i]! *= VELOCITY_DECAY
      vy[i]! *= VELOCITY_DECAY
      x[i]! += vx[i]!
      y[i]! += vy[i]!
    }
  }

  rebuild()
  for (let t = 0; t < PRESETTLE_TICKS; t++) tick()

  // ---- view ----
  let container: HTMLDivElement | undefined
  let canvas: HTMLCanvasElement | undefined
  let tooltip: HTMLDivElement | undefined
  let width = 0
  let height = 0
  let dpr = 1
  let zoom = 1
  let panX = 0
  let panY = 0
  let hovered: number | null = null
  let selected: number | null = handle.props.initialArtist ? (nodes.findIndex((node) => node.name === handle.props.initialArtist) ?? -1) : null
  if (selected === -1) selected = null
  let frame = 0
  let running = false
  let fitted = false

  function fit() {
    if (!width || !height) return
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (let i = 0; i < n; i++) {
      minX = Math.min(minX, x[i]! - radius[i]!)
      maxX = Math.max(maxX, x[i]! + radius[i]!)
      minY = Math.min(minY, y[i]! - radius[i]!)
      maxY = Math.max(maxY, y[i]! + radius[i]!)
    }
    let pad = 48
    zoom = clamp(Math.min((width - pad * 2) / (maxX - minX || 1), (height - pad * 2) / (maxY - minY || 1)), MIN_ZOOM, 2)
    panX = width / 2 - ((minX + maxX) / 2) * zoom
    panY = height / 2 - ((minY + maxY) / 2) * zoom
  }

  function clamp(value: number, min: number, max: number) {
    return Math.min(max, Math.max(min, value))
  }

  function toWorld(sx: number, sy: number) {
    return [(sx - panX) / zoom, (sy - panY) / zoom] as const
  }

  function nodeAt(sx: number, sy: number): number | null {
    let [wx, wy] = toWorld(sx, sy)
    let best: number | null = null
    let bestD = Infinity
    for (let i = 0; i < n; i++) {
      if (!visible(i)) continue
      let d = Math.hypot(x[i]! - wx, y[i]! - wy)
      // Small artists get a hit area bigger than their dot.
      let reach = Math.max(drawRadius(i), 9 / zoom)
      if (d <= reach && d < bestD) {
        best = i
        bestD = d
      }
    }
    return best
  }

  function focus() {
    return hovered ?? selected
  }

  /** The panel lists every connection; the map highlights the ones that matter. */
  function focusLinks(center: number) {
    let list = neighbors[center]!.filter((item) => visible(item.other))
    let top = list[0]?.weight ?? 1
    return list.filter((item, rank) => rank < FOCUS_LINES || Math.sqrt(item.weight / top) >= 0.4)
  }

  function draw() {
    frame = 0
    if (!canvas || !width) return
    let ctx = canvas.getContext('2d')!
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, width, height)
    ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, dpr * panX, dpr * panY)

    let sceneLabels = showScenes ? drawScenes(ctx) : []
    ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, dpr * panX, dpr * panY)

    let center = focus()
    if (center !== null && !visible(center)) center = null
    let near = new Set<number>()
    let shown = center === null ? [] : focusLinks(center)
    if (center !== null) near.add(center)
    for (let item of shown) near.add(item.other)

    // Connections: the layout's springs, quiet; the focused artist's every connection, bright.
    ctx.lineCap = 'round'
    for (let link of links) {
      let { a, b } = link.edge
      if (center !== null && (a === center || b === center)) continue
      if (!visible(a) || !visible(b)) continue
      ctx.strokeStyle = `oklch(0.88 0.006 260 / ${(center === null ? 0.07 + 0.28 * link.norm : 0.04).toFixed(3)})`
      ctx.lineWidth = (0.6 + 1.6 * link.norm) / zoom
      ctx.beginPath()
      ctx.moveTo(x[a]!, y[a]!)
      ctx.lineTo(x[b]!, y[b]!)
      ctx.stroke()
    }
    if (center !== null) {
      let top = shown[0]?.weight ?? 1
      for (let item of shown) {
        let norm = Math.sqrt(item.weight / top)
        ctx.strokeStyle = `oklch(0.8 0.2 148 / ${(0.25 + 0.65 * norm).toFixed(3)})`
        ctx.lineWidth = (0.8 + 2.2 * norm) / zoom
        ctx.beginPath()
        ctx.moveTo(x[center]!, y[center]!)
        ctx.lineTo(x[item.other]!, y[item.other]!)
        ctx.stroke()
      }
    }

    // Artists, biggest last so they sit on top; a surface ring keeps overlapping dots apart.
    for (let i = n - 1; i >= 0; i--) {
      if (!visible(i)) continue
      let dim = center !== null && !near.has(i)
      ctx.beginPath()
      ctx.arc(x[i]!, y[i]!, drawRadius(i), 0, Math.PI * 2)
      ctx.fillStyle = yearColor(yearT[i]!, dim ? 0.22 : 1)
      ctx.fill()
      ctx.lineWidth = (i === selected ? 2.5 : 1.5) / zoom
      ctx.strokeStyle = i === selected ? 'oklch(0.98 0.002 260)' : dim ? 'oklch(0.13 0.008 260 / 0.4)' : 'oklch(0.13 0.008 260)'
      ctx.stroke()
    }

    drawLabels(ctx, center, near, sceneLabels)
  }

  let shade: HTMLCanvasElement | undefined

  /**
   * Each scene as a soft shaded area behind its artists, named after its two best-known artists.
   * Drawn opaque on a scratch canvas and laid down translucent, so overlaps don't darken.
   * Returns the label boxes (screen space) so artist labels steer clear of them.
   */
  function drawScenes(ctx: CanvasRenderingContext2D): [number, number, number, number][] {
    shade ??= document.createElement('canvas')
    if (shade.width !== canvas!.width || shade.height !== canvas!.height) {
      shade.width = canvas!.width
      shade.height = canvas!.height
    }
    let sctx = shade.getContext('2d')!
    sctx.setTransform(1, 0, 0, 1, 0, 0)
    sctx.clearRect(0, 0, shade.width, shade.height)
    sctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, dpr * panX, dpr * panY)
    sctx.fillStyle = sctx.strokeStyle = '#fff'
    sctx.lineJoin = 'round'
    sctx.lineWidth = SCENE_PAD * 2

    let labels: { text: string; x: number; y: number }[] = []
    for (let s = 0; s < sceneSizes.length; s++) {
      if (sceneSizes[s]! < MIN_SCENE) continue
      let members = [...Array(n).keys()].filter((i) => scene[i] === s && visible(i))
      if (members.length < MIN_SCENE) continue
      // Leave out members the layout put far from the rest, so one stray doesn't stretch the area.
      let cx = members.reduce((sum, i) => sum + x[i]!, 0) / members.length
      let cy = members.reduce((sum, i) => sum + y[i]!, 0) / members.length
      let distance = members.map((i) => Math.hypot(x[i]! - cx, y[i]! - cy))
      let median = [...distance].sort((p, q) => p - q)[Math.floor(distance.length / 2)]!
      let core = members.filter((_, k) => distance[k]! <= Math.max(median * 2.2, 80))
      if (core.length < MIN_SCENE) continue
      let hull = convexHull(core.map((i) => [x[i]!, y[i]!] as [number, number]))
      sctx.beginPath()
      hull.forEach(([hx, hy], k) => (k ? sctx.lineTo(hx, hy) : sctx.moveTo(hx, hy)))
      sctx.closePath()
      sctx.fill()
      sctx.stroke()
      let top = Math.min(...hull.map(([, hy]) => hy)) - SCENE_PAD
      labels.push({ text: sceneNames[s]!, x: cx * zoom + panX, y: top * zoom + panY - 4 })
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.globalAlpha = 0.045
    ctx.drawImage(shade, 0, 0)
    ctx.globalAlpha = 1

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.font = '600 11px InterVariable, Inter, system-ui, sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'bottom'
    ctx.lineJoin = 'round'
    let boxes: [number, number, number, number][] = []
    for (let label of labels) {
      let text = label.text.toUpperCase()
      ctx.letterSpacing = '1.2px'
      let w = ctx.measureText(text).width + 10
      let box: [number, number, number, number] = [label.x - w / 2, label.y - 16, label.x + w / 2, label.y]
      if (boxes.some((p) => box[0] < p[2] && box[2] > p[0] && box[1] < p[3] && box[3] > p[1])) continue
      boxes.push(box)
      ctx.lineWidth = 4
      ctx.strokeStyle = 'oklch(0.13 0.008 260)'
      ctx.strokeText(text, label.x, label.y)
      ctx.fillStyle = 'oklch(0.68 0.012 260)'
      ctx.fillText(text, label.x, label.y)
    }
    ctx.letterSpacing = '0px'
    return boxes
  }

  function drawLabels(ctx: CanvasRenderingContext2D, center: number | null, near: Set<number>, reserved: [number, number, number, number][]) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.textAlign = 'center'
    ctx.textBaseline = 'top'
    ctx.lineJoin = 'round'
    let placed: [number, number, number, number][] = [...reserved]
    // The focused artist and its people first, then by plays; a label goes where it fits.
    let order = [...Array(n).keys()]
    if (center !== null) order.sort((p, q) => Number(q === center) - Number(p === center) || Number(near.has(q)) - Number(near.has(p)) || p - q)
    let budget = center !== null ? 80 : Math.max(12, Math.round((width * height) / 9000))
    for (let i of order) {
      if (!visible(i)) continue
      if (placed.length >= budget + reserved.length) break
      if (center !== null && !near.has(i) && placed.length > near.size + reserved.length) break
      let sx = x[i]! * zoom + panX
      let sy = y[i]! * zoom + panY
      if (sx < -50 || sx > width + 50 || sy < -20 || sy > height + 20) continue
      let strong = i === center || i === selected
      ctx.font = `${strong ? 650 : 550} ${strong ? 14 : 12.5}px InterVariable, Inter, system-ui, sans-serif`
      let label = nodes[i]!.name
      let w = ctx.measureText(label).width + 10
      let h = strong ? 20 : 18
      let top = sy + drawRadius(i) * zoom + 3
      let box: [number, number, number, number] = [sx - w / 2, top, sx + w / 2, top + h]
      if (!strong && placed.some((p) => box[0] < p[2] && box[2] > p[0] && box[1] < p[3] && box[3] > p[1])) continue
      placed.push(box)
      // A solid halo the colour of the page lifts the label off lines and dots behind it.
      ctx.lineWidth = 5
      ctx.strokeStyle = 'oklch(0.13 0.008 260)'
      ctx.strokeText(label, sx, top + 1)
      ctx.fillStyle = strong ? 'oklch(0.98 0.002 260)' : 'oklch(0.9 0.006 260)'
      ctx.fillText(label, sx, top + 1)
    }
  }

  function requestDraw() {
    if (!frame) frame = requestAnimationFrame(loop)
  }

  function loop() {
    frame = 0
    if (running) {
      for (let step = 0; step < 2; step++) tick()
      if (alpha < 0.004 && fixed === null) running = false
    }
    if (tween) stepTween()
    draw()
    if (running || tween) frame = requestAnimationFrame(loop)
  }

  function reheat(to = 0.4) {
    alpha = Math.max(alpha, to)
    running = true
    requestDraw()
  }

  // Smooth recentering when an artist is picked.
  // The target follows the artist, which may still be settling into place.
  let tween: { from: [number, number, number]; node: number; zoom: number; start: number } | null = null
  function centerOn(i: number) {
    tween = { from: [zoom, panX, panY], node: i, zoom: clamp(Math.max(zoom, 1.1), MIN_ZOOM, MAX_ZOOM), start: performance.now() }
    requestDraw()
  }
  function stepTween() {
    let t = clamp((performance.now() - tween!.start) / 450, 0, 1)
    let e = 1 - Math.pow(1 - t, 3)
    let [z0, x0, y0] = tween!.from
    let { node, zoom: z1 } = tween!
    let x1 = width / 2 - x[node]! * z1 - (panelSide() ? 160 : 0)
    let y1 = height / 2 - y[node]! * z1
    zoom = z0 + (z1 - z0) * e
    panX = x0 + (x1 - x0) * e
    panY = y0 + (y1 - y0) * e
    if (t >= 1) tween = null
  }

  /** The panel overlays the right of the canvas on wide screens; account for it when centering. */
  function panelSide() {
    return width >= 900
  }

  function select(i: number | null, recenter = true) {
    selected = i
    let url = new URL(location.href)
    if (i === null) url.searchParams.delete('artist')
    else url.searchParams.set('artist', nodes[i]!.name)
    history.replaceState(history.state, '', url)
    if (i !== null && recenter) centerOn(i)
    handle.update()
    requestDraw()
  }

  function toggleLayer(key: WebLayer) {
    if (layers.has(key)) {
      if (layers.size === 1) return
      layers.delete(key)
    } else layers.add(key)
    rebuild()
    reheat(0.5)
    handle.update()
  }

  function toggleScenes() {
    showScenes = !showScenes
    requestDraw()
    handle.update()
  }

  // ---- replay ----
  let playing = false

  function setReplay(year: number | null) {
    replayYear = year === null || year >= web.years.last ? null : Math.max(year, web.years.first)
    requestDraw()
    handle.update()
  }

  function stopReplay() {
    playing = false
    clearTimeout(replayTimer)
    handle.update()
  }

  function playReplay() {
    if (playing) return stopReplay()
    playing = true
    // From the start, or on from wherever the slider is.
    setReplay(replayYear === null ? web.years.first : replayYear)
    let step = () => {
      if (!playing || handle.signal.aborted) return
      if (replayYear === null) return stopReplay()
      setReplay(replayYear + 1)
      if (replayYear === null) stopReplay()
      else replayTimer = setTimeout(step, REPLAY_STEP_MS)
    }
    replayTimer = setTimeout(step, REPLAY_STEP_MS)
  }

  function showTooltip(i: number | null, sx = 0, sy = 0) {
    if (!tooltip) return
    if (i === null) {
      tooltip.hidden = true
      return
    }
    let node = nodes[i]!
    tooltip.hidden = false
    tooltip.querySelector('[data-name]')!.textContent = node.name
    tooltip.querySelector('[data-detail]')!.textContent =
      `${pluralize(node.plays, 'play')} · first heard ${year(node.firstPlayed)} · ${pluralize(neighbors[i]!.length, 'connection')}`
    let left = clamp(sx + 14, 8, width - 260)
    let top = sy + 14 + 60 > height ? sy - 64 : sy + 14
    tooltip.style.translate = `${left}px ${top}px`
  }

  // ---- input ----
  handle.queueTask(() => {
    if (!container || !canvas) return
    let options = { signal: handle.signal }
    let cv = canvas

    let resize = () => {
      let rect = cv.getBoundingClientRect()
      width = rect.width
      height = rect.height
      dpr = window.devicePixelRatio || 1
      cv.width = Math.round(width * dpr)
      cv.height = Math.round(height * dpr)
      if (!fitted && width) {
        fit()
        fitted = true
        if (selected !== null) centerOn(selected)
      }
      requestDraw()
    }
    let observer = new ResizeObserver(resize)
    observer.observe(cv)
    handle.signal.addEventListener('abort', () => {
      observer.disconnect()
      if (frame) cancelAnimationFrame(frame)
    })
    resize()
    // Let the last of the settling play out on screen.
    reheat(alpha)

    let pointers = new Map<number, { x: number; y: number }>()
    let drag: { kind: 'pan' | 'node'; node?: number; startX: number; startY: number; moved: boolean; lastX: number; lastY: number } | null = null
    let pinch: { distance: number; zoom: number } | null = null
    let local = (event: PointerEvent | WheelEvent) => {
      let rect = cv.getBoundingClientRect()
      return [event.clientX - rect.left, event.clientY - rect.top] as const
    }

    cv.addEventListener(
      'pointerdown',
      (event) => {
        let [sx, sy] = local(event)
        pointers.set(event.pointerId, { x: sx, y: sy })
        cv.setPointerCapture(event.pointerId)
        if (pointers.size === 2) {
          let [p, q] = [...pointers.values()] as [{ x: number; y: number }, { x: number; y: number }]
          pinch = { distance: Math.hypot(p.x - q.x, p.y - q.y), zoom }
          if (drag?.kind === 'node') fixed = null
          drag = null
          return
        }
        let hit = nodeAt(sx, sy)
        drag = { kind: hit === null ? 'pan' : 'node', node: hit ?? undefined, startX: sx, startY: sy, lastX: sx, lastY: sy, moved: false }
        tween = null
      },
      options,
    )

    cv.addEventListener(
      'pointermove',
      (event) => {
        let [sx, sy] = local(event)
        if (pointers.has(event.pointerId)) pointers.set(event.pointerId, { x: sx, y: sy })
        if (pinch && pointers.size === 2) {
          let [p, q] = [...pointers.values()] as [{ x: number; y: number }, { x: number; y: number }]
          let mid = [(p.x + q.x) / 2, (p.y + q.y) / 2] as const
          zoomAt(mid[0], mid[1], (pinch.zoom * Math.hypot(p.x - q.x, p.y - q.y)) / pinch.distance)
          return
        }
        if (drag) {
          if (!drag.moved && Math.hypot(sx - drag.startX, sy - drag.startY) > 4) {
            drag.moved = true
            if (drag.kind === 'node') {
              fixed = drag.node!
              reheat(0.3)
            }
          }
          if (drag.moved) {
            if (drag.kind === 'pan') {
              panX += sx - drag.lastX
              panY += sy - drag.lastY
              requestDraw()
            } else {
              let [wx, wy] = toWorld(sx, sy)
              x[drag.node!] = wx
              y[drag.node!] = wy
              alpha = Math.max(alpha, 0.25)
              running = true
              requestDraw()
            }
          }
          drag.lastX = sx
          drag.lastY = sy
          if (drag.kind === 'node') showTooltip(null)
          return
        }
        let hit = event.pointerType === 'mouse' ? nodeAt(sx, sy) : null
        cv.style.cursor = hit === null ? 'grab' : 'pointer'
        if (hit !== hovered) {
          hovered = hit
          requestDraw()
        }
        showTooltip(hit, sx, sy)
      },
      options,
    )

    let release = (event: PointerEvent) => {
      pointers.delete(event.pointerId)
      if (pointers.size < 2) pinch = null
      if (!drag) return
      if (!drag.moved && event.type === 'pointerup') select(drag.node ?? null, drag.node !== undefined && drag.node !== selected)
      if (drag.kind === 'node' && drag.moved) fixed = null
      drag = null
    }
    cv.addEventListener('pointerup', release, options)
    cv.addEventListener('pointercancel', release, options)
    cv.addEventListener(
      'pointerleave',
      () => {
        if (hovered !== null) {
          hovered = null
          requestDraw()
        }
        showTooltip(null)
      },
      options,
    )

    cv.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault()
        let [sx, sy] = local(event)
        // Trackpad pinches arrive as ctrl+wheel with small deltas; mouse wheels as larger steps.
        let factor = Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.0015))
        zoomAt(sx, sy, zoom * factor)
      },
      { ...options, passive: false },
    )

    document.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Escape' && selected !== null) select(null)
      },
      options,
    )
  })

  function zoomAt(sx: number, sy: number, next: number) {
    next = clamp(next, MIN_ZOOM, MAX_ZOOM)
    let [wx, wy] = toWorld(sx, sy)
    zoom = next
    panX = sx - wx * zoom
    panY = sy - wy * zoom
    tween = null
    requestDraw()
  }

  function zoomBy(factor: number) {
    zoomAt(width / 2, height / 2, zoom * factor)
  }

  /** Picking a name from the suggestions (or typing one exactly) selects that artist. */
  function onSearch(input: HTMLInputElement) {
    let i = nodes.findIndex((node) => node.name.toLowerCase() === input.value.trim().toLowerCase())
    if (i >= 0) {
      select(i)
      input.value = ''
      input.blur()
    }
  }

  // ---- render ----
  return () => {
    let { size, sizes } = handle.props
    let current = selected
    let gradient = `linear-gradient(to right, ${yearColor(0)}, ${yearColor(0.5)}, ${yearColor(1)})`

    return (
      <div>
        <div class="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
          <div class="flex flex-wrap items-center gap-1" role="group" aria-label="Connect artists by">
            {LAYERS.map((layer) => {
              let empty = web.totals[layer.key] === 0
              return (
                <button
                  key={layer.key}
                  type="button"
                  class="chip flex items-center gap-2 border border-white/10 aria-pressed:border-brand-500/50 aria-pressed:bg-brand-500/10 aria-pressed:text-ink-50 disabled:cursor-not-allowed disabled:opacity-40"
                  aria-pressed={layers.has(layer.key) ? 'true' : 'false'}
                  disabled={empty}
                  title={empty ? emptyHint(layer.key) : layer.hint}
                  mix={on('click', () => toggleLayer(layer.key))}
                >
                  <span class={`size-2 rounded-full ${layers.has(layer.key) ? 'bg-brand-400' : 'bg-ink-700'}`} />
                  {layer.label}
                </button>
              )
            })}
          </div>
          <button
            type="button"
            class="chip flex items-center gap-2 border border-white/10 aria-pressed:border-white/25 aria-pressed:bg-white/10 aria-pressed:text-ink-50"
            aria-pressed={showScenes ? 'true' : 'false'}
            title="Shade groups of artists that belong together, named after their best-known two"
            mix={on('click', toggleScenes)}
          >
            <span class={`size-2 rounded-sm ${showScenes ? 'bg-ink-200' : 'bg-ink-700'}`} />
            Scenes
          </button>
          <div class="flex items-center gap-1 text-sm text-ink-400">
            <span class="mr-1">Artists</span>
            {sizes.filter((option) => option <= size || nodes.length >= size).map((option) => (
              <a key={option} href={`?n=${option}`} class="chip px-2.5 py-1" aria-current={option === size ? 'page' : undefined}>
                {option}
              </a>
            ))}
          </div>
          <label class="ml-auto flex items-center">
            <span class="sr-only">Find an artist</span>
            <input
              class="input w-56 py-1.5"
              type="search"
              placeholder="Find an artist…"
              list="artist-web-names"
              mix={on('input', (event) => onSearch(event.currentTarget))}
            />
            <datalist id="artist-web-names">
              {nodes.map((node) => (
                <option key={node.name} value={node.name} />
              ))}
            </datalist>
          </label>
        </div>

        <div class="relative" mix={ref((node: HTMLDivElement) => (container = node))}>
          <canvas
            class="card block h-[72vh] min-h-[28rem] w-full cursor-grab touch-none select-none"
            aria-label="Map of your artists: closer and connected artists belong together in your listening. Use the search box or the list below to explore."
            role="img"
            mix={ref((node: HTMLCanvasElement) => (canvas = node))}
          />

          <div
            hidden
            class="pointer-events-none absolute top-0 left-0 max-w-64 rounded-lg border border-white/10 bg-ink-900/95 px-3 py-2 shadow-xl"
            mix={ref((node: HTMLDivElement) => (tooltip = node))}
          >
            <p data-name class="truncate text-sm font-semibold" />
            <p data-detail class="text-xs text-ink-400" />
          </div>

          <div class="pointer-events-none absolute bottom-3 left-3 rounded-lg bg-ink-950/70 px-3 py-2 text-xs text-ink-400 backdrop-blur">
            <div class="flex items-center gap-2">
              <span>First heard</span>
              <span class="tabular-nums">{minYear}</span>
              <span class="h-2 w-24 rounded-full" style={{ backgroundImage: gradient }} />
              <span class="tabular-nums">{maxYear}</span>
            </div>
            <p class="mt-1">Size: plays · drag to move, scroll to zoom</p>
          </div>

          {replayYear !== null ? (
            <p class="pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 font-display text-6xl font-bold text-ink-50/15 tabular-nums" aria-live="polite">
              {replayYear}
            </p>
          ) : null}

          {web.years.last > web.years.first ? (
            <div class="card mt-3 flex items-center gap-3 px-3 py-2 sm:absolute sm:bottom-3 sm:left-1/2 sm:mt-0 sm:w-[28rem] sm:-translate-x-1/2">
              <button
                type="button"
                class="grid size-8 shrink-0 place-items-center rounded-full bg-brand-500 text-ink-950 hover:bg-brand-400"
                aria-label={playing ? 'Pause the replay' : 'Replay how your web grew, year by year'}
                title={playing ? 'Pause' : 'Replay how your web grew'}
                mix={on('click', playReplay)}
              >
                <svg viewBox="0 0 24 24" class="size-4" fill="currentColor" aria-hidden="true">
                  <path d={playing ? 'M7 5h3v14H7zM14 5h3v14h-3z' : 'M8 5.5v13l11-6.5z'} />
                </svg>
              </button>
              <input
                type="range"
                class="min-w-0 flex-1 accent-brand-500"
                min={web.years.first}
                max={web.years.last}
                step={1}
                value={replayYear ?? web.years.last}
                aria-label="Show your web as of year"
                mix={on('input', (event) => {
                  if (playing) stopReplay()
                  setReplay(Number(event.currentTarget.value))
                })}
              />
              <span class="w-20 shrink-0 text-right text-xs text-ink-400 tabular-nums">{replayYear === null ? 'Today' : `End of ${replayYear}`}</span>
            </div>
          ) : null}

          <div class="absolute top-3 left-3 flex flex-col gap-1">
            <ZoomButton label="Zoom in" onPress={() => zoomBy(1.3)}>
              +
            </ZoomButton>
            <ZoomButton label="Zoom out" onPress={() => zoomBy(1 / 1.3)}>
              −
            </ZoomButton>
            <ZoomButton
              label="Fit everything"
              onPress={() => {
                fit()
                requestDraw()
              }}
            >
              ⤢
            </ZoomButton>
          </div>

          {current !== null ? (
            <Panel
              key={current}
              node={nodes[current]!}
              index={current}
              nodes={nodes}
              neighbors={neighbors[current]!}
              layers={layers}
              scene={sceneSizes[scene[current]!]! >= MIN_SCENE ? { name: sceneNames[scene[current]!]!, size: sceneSizes[scene[current]!]! } : null}
              onSelect={(i) => select(i)}
              onClose={() => select(null)}
            />
          ) : null}
        </div>
      </div>
    )
  }
})

function emptyHint(layer: WebLayer) {
  if (layer === 'playlists') return "Your playlists haven't been read yet. They're indexed in the background; check back soon."
  if (layer === 'sources') return 'No plays from playlists or mixes yet. Spotify only reports where a play came from for synced plays.'
  if (layer === 'features') return 'None of your artists share a song credit yet. Credits fill in as artwork and details are fetched (Data & Sync).'
  if (layer === 'discovered') return 'Your history is too short to tell when you found each artist.'
  return 'Not enough listening yet.'
}

function ZoomButton(handle: Handle<{ label: string; onPress: () => void; children?: string }>) {
  return () => (
    <button
      type="button"
      aria-label={handle.props.label}
      title={handle.props.label}
      class="grid size-8 place-items-center rounded-lg border border-white/10 bg-ink-900/80 text-base text-ink-200 backdrop-blur hover:bg-ink-800 hover:text-ink-50"
      mix={on('click', () => handle.props.onPress())}
    >
      {handle.props.children}
    </button>
  )
}

function Panel(
  handle: Handle<{
    node: WebNode
    index: number
    nodes: WebNode[]
    neighbors: { edge: WebEdge; other: number; weight: number }[]
    layers: ReadonlySet<WebLayer>
    onSelect: (i: number) => void
    onClose: () => void
    scene: { name: string; size: number } | null
  }>,
) {
  return () => {
    let { node, index, nodes, neighbors, layers, onSelect, onClose, scene } = handle.props
    let top = neighbors[0]?.weight ?? 1
    return (
      <aside class="card animate-rise mt-3 flex max-h-[72vh] flex-col overflow-hidden min-[900px]:absolute min-[900px]:top-3 min-[900px]:right-3 min-[900px]:bottom-3 min-[900px]:mt-0 min-[900px]:max-h-none min-[900px]:w-80">
        <div class="flex items-start gap-3 border-b border-white/5 p-4">
          {node.imageUrl ? (
            <img src={node.imageUrl} alt="" class="size-14 shrink-0 rounded-full object-cover" />
          ) : (
            <span class="grid size-14 shrink-0 place-items-center rounded-full bg-ink-800 text-ink-500">♪</span>
          )}
          <div class="min-w-0 flex-1">
            <h2 class="truncate font-display text-lg font-semibold">{node.name}</h2>
            <p class="text-xs text-ink-400">
              {pluralize(node.plays, 'play')} · {pluralize(node.tracks, 'song')} · first heard {year(node.firstPlayed)}
            </p>
            {scene ? (
              <p class="mt-0.5 truncate text-xs text-ink-400" title={`One of ${scene.size} artists in this scene`}>
                Scene: <span class="text-ink-200">{scene.name}</span>
              </p>
            ) : null}
            <a href={routes.explore.artist.href({ name: node.name })} class="mt-1 inline-block text-xs font-semibold text-brand-300 hover:underline">
              Artist page →
            </a>
          </div>
          <button type="button" aria-label="Close" class="-mt-1 -mr-1 rounded-md px-2 py-1 text-ink-400 hover:bg-white/5 hover:text-ink-50" mix={on('click', onClose)}>
            ✕
          </button>
        </div>
        <div class="min-h-0 flex-1 overflow-y-auto p-2">
          {neighbors.length === 0 ? (
            <p class="p-3 text-sm text-ink-400">No connections with the layers you have on. Try turning on another one above.</p>
          ) : (
            <ol>
              <li class="px-2 pt-1 pb-2 eyebrow">{pluralize(neighbors.length, 'connection')}</li>
              {neighbors.map((item) => (
                <li key={item.other}>
                  <button
                    type="button"
                    class="w-full rounded-lg px-2 py-2 text-left hover:bg-white/5"
                    mix={on('click', () => onSelect(item.other))}
                  >
                    <span class="flex items-center gap-2">
                      <span class="min-w-0 flex-1 truncate text-sm font-medium">{nodes[item.other]!.name}</span>
                      <span class="h-1 w-12 shrink-0 overflow-hidden rounded-full bg-white/5" aria-hidden="true">
                        <span class="block h-full rounded-full bg-brand-500" style={{ width: `${Math.max(8, Math.sqrt(item.weight / top) * 100)}%` }} />
                      </span>
                    </span>
                    {describeEdge(item.edge, nodes, index, layers).map((line) => (
                      <span class="mt-0.5 block text-xs text-ink-400">{line}</span>
                    ))}
                  </button>
                </li>
              ))}
            </ol>
          )}
        </div>
      </aside>
    )
  }
}
