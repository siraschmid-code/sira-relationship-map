/**
 * SIRA test map: reads `src/site-content/main.yaml` plus Markdown under
 * `writing/`, `shop/`, `portfolios/`, and `<project-slug>/` for each published project
 * (excluding slugs that match the three standard roots so `shop/` is not scanned twice).
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { cwd } from "node:process";
import YAML from "yaml";

import graphDefaultOffsets from "@/data/connections-graph-default-offsets.json";
import type { HubTitleFrame } from "@/lib/hub-link-anchor";
import {
  buildDegreeMap,
  clampSpiralOrigin,
  estimateColumnStackHeight,
  estimateLabelHeightPx,
  estimateLabelWidthPx,
  fontSizeFromDegree,
  LINK_DOT_GAP,
  LINK_DOT_R,
  placeColumnStackInRegion,
  placeWordCloudInRegion,
  type WordCloudBBox,
  type WordCloudPlacementRegion,
} from "@/lib/connections-word-cloud-layout";

function fingerprintJsonPayload(payload: unknown): string {
  const s = JSON.stringify(payload);
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = Math.imul(h, 33) ^ s.charCodeAt(i);
  }
  return `${(h >>> 0).toString(16)}:${s.length}`;
}

const DEFAULT_OFFSETS_FINGERPRINT = fingerprintJsonPayload(graphDefaultOffsets);

export type GraphNodeKind = "project" | "writing" | "shop";

/** Hub project: placed at projects-spiral center in the layout algo; uppercase title frame; draggable like other nodes. */
export const HUB_PROJECT_NODE_ID = "project:sira-core";

const HUB_LABEL_FONT_PX = 24;
const HUB_RESERVED_OBSTACLE_W = 520;
const HUB_RESERVED_OBSTACLE_H = 108;

export type GraphNode = {
  id: string;
  kind: GraphNodeKind;
  label: string;
  href: string;
};

export type GraphLink = {
  source: string;
  target: string;
};

export type ConnectionsGraphData = {
  nodes: GraphNode[];
  links: GraphLink[];
};

type MainYaml = {
  projects?: Array<{
    slug: string;
    title: string;
    published?: boolean;
    description?: string;
    partOfSeries?: string | null;
    relatedProjects?: string[];
  }>;
};

type PendingMarkdownRef = {
  sourceId: string;
  targetToken: string;
};

/** Project root + `src/site-content` (works after Vite bundles `import.meta.url` under `dist/`). */
function siteContentDir(): string {
  return join(cwd(), "src/site-content");
}

function parseMarkdownFile(
  path: string
): { data: Record<string, unknown>; body: string } {
  const raw = readFileSync(path, "utf8");
  if (!raw.startsWith("---")) return { data: {}, body: raw };
  const end = raw.indexOf("\n---\n", 3);
  if (end === -1) return { data: {}, body: raw };
  const fm = raw.slice(3, end);
  let data: Record<string, unknown> = {};
  try {
    data = YAML.parse(fm) as Record<string, unknown>;
  } catch {
    /* ignore invalid frontmatter */
  }
  return { data, body: raw.slice(end + 5) };
}

function walkMarkdownFiles(dir: string): string[] {
  let st: ReturnType<typeof statSync>;
  try {
    st = statSync(dir);
  } catch {
    return [];
  }
  if (!st.isDirectory()) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name.startsWith(".")) continue;
    const full = join(dir, name);
    const s = statSync(full);
    if (s.isDirectory()) out.push(...walkMarkdownFiles(full));
    else if (name.endsWith(".md")) out.push(full);
  }
  return out;
}

const STANDARD_CONTENT_DIRS = new Set(["writing", "shop", "portfolios"]);

function mdNodeId(
  folder: "writing" | "shop" | "portfolios",
  filePath: string,
  baseDir: string
): string {
  const folderDir = join(baseDir, folder);
  const rel = relative(folderDir, filePath).replace(/\\/g, "/");
  const slug = rel.replace(/\.md$/i, "").replace(/\//g, ":");
  if (folder === "writing") return `writing:${slug}`;
  if (folder === "shop") return `shop:${slug}`;
  return `shop:portfolio:${slug}`;
}

/** Markdown under `site-content/<threadSlug>/` (thread = project slug). */
function mdNodeIdThread(threadSlug: string, filePath: string, baseDir: string): string {
  const folderDir = join(baseDir, threadSlug);
  const rel = relative(folderDir, filePath).replace(/\\/g, "/");
  const pathSlug = rel.replace(/\.md$/i, "").replace(/\//g, ":");
  return `shop:thread:${threadSlug}:${pathSlug}`;
}

function isMarkdownRootDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function resolveMarkdownRefTarget(
  sourceId: string,
  targetToken: string,
  markdownNodeIds: Set<string>
): string | null {
  const norm = targetToken
    .replace(/\.md$/i, "")
    .replace(/\\/g, "/")
    .replace(/\//g, ":")
    .trim();
  if (!norm) return null;

  // Prefer resolving inside the same thread: shop:thread:<slug>:...
  const threadMatch = /^shop:thread:([^:]+):/.exec(sourceId);
  if (threadMatch) {
    const threadSlug = threadMatch[1]!;
    const exactInThread = `shop:thread:${threadSlug}:${norm}`;
    if (markdownNodeIds.has(exactInThread)) return exactInThread;
    if (!norm.includes(":")) {
      const inThread = [...markdownNodeIds].filter(
        (id) =>
          id.startsWith(`shop:thread:${threadSlug}:`) &&
          (id === `shop:thread:${threadSlug}:${norm}` || id.endsWith(`:${norm}`))
      );
      if (inThread.length === 1) return inThread[0]!;
    }
  }

  const directCandidates = [`writing:${norm}`, `shop:${norm}`, `shop:portfolio:${norm}`];
  for (const c of directCandidates) {
    if (markdownNodeIds.has(c)) return c;
  }

  // Fallback: if there is a unique markdown node whose id ends with ":<norm>", use it.
  const suffixMatches = [...markdownNodeIds].filter(
    (id) => id === norm || id.endsWith(`:${norm}`)
  );
  if (suffixMatches.length === 1) return suffixMatches[0]!;
  return null;
}

/**
 * Build nodes and edges from `src/site-content` (YAML + Markdown only; no Astro collections).
 */
export function buildConnectionsGraphFromSiteContent(): ConnectionsGraphData {
  const base = siteContentDir();
  const mainPath = join(base, "main.yaml");
  const main = YAML.parse(readFileSync(mainPath, "utf8")) as MainYaml;

  const nodes: GraphNode[] = [];
  const links: GraphLink[] = [];
  const edgeKeys = new Set<string>();
  const markdownNodeIds = new Set<string>();
  const pendingMarkdownRefs: PendingMarkdownRef[] = [];

  function addEdge(a: string, b: string): void {
    if (a === b) return;
    const k = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (edgeKeys.has(k)) return;
    edgeKeys.add(k);
    links.push({ source: a, target: b });
  }

  const projectSlugs = new Set<string>();
  for (const p of main.projects ?? []) {
    if (p.published !== false) projectSlugs.add(p.slug);
  }

  for (const p of main.projects ?? []) {
    if (p.published === false) continue;
    nodes.push({
      id: `project:${p.slug}`,
      kind: "project",
      label: p.title,
      href: `#project-${p.slug}`,
    });
  }

  for (const p of main.projects ?? []) {
    if (p.published === false) continue;
    const from = `project:${p.slug}`;
    for (const raw of p.relatedProjects ?? []) {
      const tgt = String(raw).replace(/\.yaml$/i, "").trim();
      if (!projectSlugs.has(tgt)) continue;
      addEdge(from, `project:${tgt}`);
    }
  }

  const mdRoots: Array<{ folder: "writing" | "shop" | "portfolios"; kind: GraphNodeKind }> =
    [
      { folder: "writing", kind: "writing" },
      { folder: "shop", kind: "shop" },
      { folder: "portfolios", kind: "shop" },
    ];

  function ingestMarkdownFile(
    file: string,
    kind: GraphNodeKind,
    id: string
  ): void {
    const { data } = parseMarkdownFile(file);
    if (data.published === false) return;
    const title = String(data.title ?? "Untitled");
    nodes.push({
      id,
      kind,
      label: title,
      href: `#${id.replace(/:/g, "-")}`,
    });
    markdownNodeIds.add(id);
    const rp = data.relatedProject ?? data.relatedProjects;
    const refs = Array.isArray(rp) ? rp : rp != null ? [rp] : [];
    for (const r of refs) {
      const slug = String(r).replace(/\.yaml$/i, "").trim();
      if (projectSlugs.has(slug)) {
        addEdge(id, `project:${slug}`);
      } else {
        pendingMarkdownRefs.push({ sourceId: id, targetToken: slug });
      }
    }
    const nl = data.nextLayer ?? data.nextLayers;
    const nextRefs = Array.isArray(nl) ? nl : nl != null ? [nl] : [];
    for (const nref of nextRefs) {
      const token = String(nref).trim();
      if (!token) continue;
      pendingMarkdownRefs.push({ sourceId: id, targetToken: token });
    }
  }

  for (const { folder, kind } of mdRoots) {
    const dir = join(base, folder);
    for (const file of walkMarkdownFiles(dir)) {
      ingestMarkdownFile(file, kind, mdNodeId(folder, file, base));
    }
  }

  for (const threadSlug of projectSlugs) {
    if (STANDARD_CONTENT_DIRS.has(threadSlug)) continue;
    const dir = join(base, threadSlug);
    if (!isMarkdownRootDir(dir)) continue;
    for (const file of walkMarkdownFiles(dir)) {
      ingestMarkdownFile(file, "shop", mdNodeIdThread(threadSlug, file, base));
    }
  }

  for (const ref of pendingMarkdownRefs) {
    const target = resolveMarkdownRefTarget(
      ref.sourceId,
      ref.targetToken,
      markdownNodeIds
    );
    if (target) addEdge(ref.sourceId, target);
  }

  return { nodes, links };
}

/** Logical band: projects hub, writing, shop & portfolios */
export type GraphColumn = "projects" | "writing" | "shop";

export type PositionedGraphNode = GraphNode & {
  x: number;
  y: number;
  column: GraphColumn;
  labelX: number;
  labelY: number;
  labelTextAnchor: "start" | "end" | "middle";
  cloudFontSize: number;
  labelDisplay: string;
  labelLine2?: string;
  labelLine1Y?: number;
  labelLine2Y?: number;
  cloudHitW: number;
  cloudHitH: number;
  /** When set, node is pinned at layout center with {@link HUB_PROJECT_NODE_ID} styling rules. */
  isHubAnchor?: boolean;
  /** SVG rect (top-left + size) drawn around the hub title only. */
  hubTitleFrame?: HubTitleFrame;
  /**
   * Cluster center is left of page midline: dot east of label, `text-anchor: end` at glyph right.
   * Right of midline keeps default dot west + `start`.
   */
  dotEastOfLabel?: boolean;
  /** Label width from word-cloud box (for hit rect when {@link dotEastOfLabel}). */
  labelGlyphWidth?: number;
};

export type GraphLayoutRegion = {
  column: GraphColumn;
  ariaLabel: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

const CONSTELLATION_REGION_SPECS = [
  {
    column: "projects" as const,
    ariaLabel: "Projects",
    x: 40,
    yOffset: 54,
    width: 1608,
    height: 528,
  },
  {
    column: "writing" as const,
    ariaLabel: "Writing",
    x: 52,
    yOffset: 624,
    width: 612,
    height: 540,
  },
  {
    column: "shop" as const,
    ariaLabel: "Shop & portfolios",
    x: 1028,
    yOffset: 640,
    width: 668,
    height: 288,
  },
] as const;

const COLUMN_CLOUD_NUDGES: ReadonlyArray<{
  ox: number;
  oy: number;
  phase: number;
}> = [
  { ox: 0.12, oy: 0.1, phase: 1.05 },
  { ox: -0.07, oy: 0.055, phase: 2.2 },
  { ox: -0.08, oy: 0.06, phase: 2.5 },
];

export const GRAPH_LAYOUT = {
  viewWidth: 1760,
  topBlock: 36,
  bottomPad: 48,
} as const;

const TOP_BLOCK = GRAPH_LAYOUT.topBlock;
const BOTTOM_PAD = GRAPH_LAYOUT.bottomPad;
const VIEW_WIDTH = GRAPH_LAYOUT.viewWidth;

const CLUSTER_TITLE_PLACEMENT_INSET = 50;
const WRITING_STACK_COLLISION_GAP = 44;

function wordCloudPlacementRect(
  reg: GraphLayoutRegion,
  column: GraphColumn,
  innerH: number,
  nudge: { ox: number; oy: number; phase: number }
): WordCloudPlacementRegion {
  let x = reg.x;
  const y = reg.y + CLUSTER_TITLE_PLACEMENT_INSET;
  let width = reg.width;
  let collisionGap: number | undefined;

  if (column === "writing") {
    collisionGap = WRITING_STACK_COLLISION_GAP;
  }

  return {
    x,
    y,
    width,
    height: innerH,
    originDx: nudge.ox * width,
    originDy: nudge.oy * innerH,
    spiralPhase: nudge.phase,
    ...(collisionGap != null ? { collisionGap } : {}),
  };
}

function readDefaultPairMap(
  value: unknown
): Map<string, [number, number]> {
  const m = new Map<string, [number, number]>();
  if (!value || typeof value !== "object") return m;
  const rec = value as Record<string, readonly [number, number] | number[]>;
  for (const [id, pair] of Object.entries(rec)) {
    if (!Array.isArray(pair) || pair.length !== 2) continue;
    const a = Number(pair[0]);
    const b = Number(pair[1]);
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    m.set(id, [a, b]);
  }
  return m;
}

function readDefaultLayoutMaps(): {
  positions: Map<string, [number, number]>;
  offsets: Map<string, [number, number]>;
} {
  const raw = graphDefaultOffsets as {
    positions?: Record<string, readonly [number, number] | number[]>;
    offsets?: Record<string, readonly [number, number] | number[]>;
  };
  return {
    positions: readDefaultPairMap(raw?.positions),
    offsets: readDefaultPairMap(raw?.offsets),
  };
}

function applyOffsetDeltaToPositioned(
  positioned: PositionedGraphNode[],
  offsets: Map<string, [number, number]>
): void {
  for (const n of positioned) {
    const d = offsets.get(n.id);
    if (!d) continue;
    const [dx, dy] = d;
    n.x += dx;
    n.y += dy;
    n.labelX += dx;
    n.labelY += dy;
    if (n.labelLine1Y != null) n.labelLine1Y += dy;
    if (n.labelLine2Y != null) n.labelLine2Y += dy;
    if (n.isHubAnchor && n.hubTitleFrame != null) {
      n.hubTitleFrame = {
        ...n.hubTitleFrame,
        x: n.hubTitleFrame.x + dx,
        y: n.hubTitleFrame.y + dy,
      };
    }
  }
}

function applyAbsolutePositionsToPositioned(
  positioned: PositionedGraphNode[],
  positions: Map<string, [number, number]>
): void {
  for (const n of positioned) {
    const p = positions.get(n.id);
    if (!p) continue;
    const [px, py] = p;
    const dx = px - n.x;
    const dy = py - n.y;
    n.x = px;
    n.y = py;
    n.labelX += dx;
    n.labelY += dy;
    if (n.labelLine1Y != null) n.labelLine1Y += dy;
    if (n.labelLine2Y != null) n.labelLine2Y += dy;
    if (n.isHubAnchor && n.hubTitleFrame != null) {
      n.hubTitleFrame = {
        ...n.hubTitleFrame,
        x: n.hubTitleFrame.x + dx,
        y: n.hubTitleFrame.y + dy,
      };
    }
  }
}

function nodesByColumn(
  column: GraphColumn,
  mainProjects: GraphNode[],
  writings: GraphNode[],
  shops: GraphNode[]
): GraphNode[] {
  const byColumn: Record<GraphColumn, GraphNode[]> = {
    projects: mainProjects,
    writing: writings,
    shop: shops,
  };
  return byColumn[column];
}

function buildHubPositioned(
  node: GraphNode,
  anchorX: number,
  anchorY: number
): PositionedGraphNode {
  const labelDisplay = node.label.toLocaleUpperCase("de-DE");
  const textH = estimateLabelHeightPx(HUB_LABEL_FONT_PX);
  const textW = estimateLabelWidthPx(labelDisplay, HUB_LABEL_FONT_PX);
  const labelY = anchorY + LINK_DOT_R + 10 + textH / 2;
  const top = anchorY - LINK_DOT_R;
  const bottom = labelY + textH / 2;
  const cloudHitW = Math.max(textW + 48, 340);
  const cloudHitH = bottom - top + 10;
  const titlePadX = 14;
  const titlePadY = 10;
  const frameW = textW + 2 * titlePadX;
  const frameH = textH + 2 * titlePadY;
  const frameX = anchorX - frameW / 2;
  const frameY = labelY - textH / 2 - titlePadY;
  return {
    ...node,
    x: anchorX,
    y: anchorY,
    column: "projects",
    labelX: anchorX,
    labelY,
    labelTextAnchor: "middle",
    cloudFontSize: HUB_LABEL_FONT_PX,
    labelDisplay,
    cloudHitW,
    cloudHitH,
    isHubAnchor: true,
    hubTitleFrame: { x: frameX, y: frameY, w: frameW, h: frameH },
  };
}

export function layoutConnectionsGraph(data: ConnectionsGraphData): {
  positioned: PositionedGraphNode[];
  links: GraphLink[];
  viewBox: string;
  regions: GraphLayoutRegion[];
  algoDotPositions: Record<string, [number, number]>;
  defaultsFingerprint: string;
} {
  const mainProjects = [...data.nodes]
    .filter((n) => n.kind === "project")
    .sort((a, b) =>
      a.label.localeCompare(b.label, undefined, { sensitivity: "base" })
    );

  const writings = [...data.nodes]
    .filter((n) => n.kind === "writing")
    .sort((a, b) =>
      a.label.localeCompare(b.label, undefined, { sensitivity: "base" })
    );

  const shops = [...data.nodes]
    .filter((n) => n.kind === "shop")
    .sort((a, b) =>
      a.label.localeCompare(b.label, undefined, { sensitivity: "base" })
    );

  const degrees = buildDegreeMap(data.links);
  const allPlacedNodes = [...mainProjects, ...writings, ...shops];
  let minDeg = Infinity;
  let maxDeg = 0;
  for (const n of allPlacedNodes) {
    const d = degrees.get(n.id) ?? 1;
    minDeg = Math.min(minDeg, d);
    maxDeg = Math.max(maxDeg, d);
  }
  if (!Number.isFinite(minDeg)) minDeg = 1;

  function toCloudInputs(nodes: GraphNode[]) {
    return nodes.map((n) => ({
      id: n.id,
      label: n.label,
      degree: degrees.get(n.id) ?? 1,
      fontSize: fontSizeFromDegree(
        degrees.get(n.id) ?? 1,
        minDeg,
        maxDeg,
        10.5,
        22
      ),
    }));
  }

  const defaultLayout = readDefaultLayoutMaps();

  const regions: GraphLayoutRegion[] = CONSTELLATION_REGION_SPECS.map(
    (spec) => {
      const x = spec.x;
      const y = TOP_BLOCK + spec.yOffset;
      return {
        column: spec.column,
        ariaLabel: spec.ariaLabel,
        x,
        y,
        width: spec.width,
        height: spec.height,
      };
    }
  );

  const placements = new Map<string, WordCloudBBox>();

  let projectsHubAnchor: { ax: number; ay: number } | null = null;

  for (let i = 0; i < regions.length; i++) {
    const reg = regions[i]!;
    const colNodes = nodesByColumn(reg.column, mainProjects, writings, shops);
    const placementNodes =
      reg.column === "projects"
        ? colNodes.filter((n) => n.id !== HUB_PROJECT_NODE_ID)
        : colNodes;
    const nudge = COLUMN_CLOUD_NUDGES[i] ?? { ox: 0, oy: 0, phase: 0 };
    const inputs = toCloudInputs(placementNodes);
    const baseInnerH = Math.max(100, reg.height - CLUSTER_TITLE_PLACEMENT_INSET);
    let innerH = baseInnerH;
    if (reg.column === "writing") {
      const preRect = wordCloudPlacementRect(reg, reg.column, baseInnerH, nudge);
      const rowGap = Math.max(
        16,
        Math.min(26, WRITING_STACK_COLLISION_GAP * 0.42)
      );
      innerH = Math.max(
        baseInnerH,
        estimateColumnStackHeight(inputs, preRect.width, rowGap)
      );
    }
    const placeRectBase = wordCloudPlacementRect(reg, reg.column, innerH, nudge);
    let placeRect: WordCloudPlacementRegion = placeRectBase;
    if (reg.column === "projects") {
      let ax =
        placeRectBase.x +
        placeRectBase.width / 2 +
        (placeRectBase.originDx ?? 0);
      let ay =
        placeRectBase.y +
        placeRectBase.height / 2 +
        (placeRectBase.originDy ?? 0);
      [ax, ay] = clampSpiralOrigin(
        ax,
        ay,
        placeRectBase.x,
        placeRectBase.y,
        placeRectBase.width,
        placeRectBase.height
      );
      projectsHubAnchor = { ax, ay };
      placeRect = {
        ...placeRectBase,
        reservedObstacles: [
          {
            cx: ax,
            cy: ay,
            w: HUB_RESERVED_OBSTACLE_W,
            h: HUB_RESERVED_OBSTACLE_H,
          },
        ],
      };
    }
    const boxMap =
      reg.column === "writing"
        ? placeColumnStackInRegion(inputs, placeRect)
        : placeWordCloudInRegion(inputs, placeRect);
    boxMap.forEach((v, k) => placements.set(k, v));
  }

  const writingRegion = regions.find((r) => r.column === "writing");
  if (writingRegion) {
    let contentBottom = writingRegion.y + CLUSTER_TITLE_PLACEMENT_INSET;
    for (const w of writings) {
      const b = placements.get(w.id);
      if (b) contentBottom = Math.max(contentBottom, b.dotY + b.h / 2 + 28);
    }
    writingRegion.height = Math.max(
      writingRegion.height,
      contentBottom - writingRegion.y + 12
    );
  }

  let maxBottom: number = TOP_BLOCK;
  for (const reg of regions) {
    maxBottom = Math.max(maxBottom, reg.y + reg.height);
  }
  for (const b of placements.values()) {
    maxBottom = Math.max(maxBottom, b.dotY + b.h / 2);
  }
  const totalHeight = Math.ceil(maxBottom + BOTTOM_PAD + 28);

  function positionedFallback(
    node: GraphNode,
    column: GraphColumn,
    reg: GraphLayoutRegion
  ): PositionedGraphNode {
    const cx = reg.x + reg.width / 2;
    const cy = reg.y + reg.height / 2;
    return {
      ...node,
      x: cx,
      y: cy,
      column,
      labelX: cx + LINK_DOT_R + LINK_DOT_GAP,
      labelY: cy,
      labelTextAnchor: "start",
      cloudFontSize: 11,
      labelDisplay: node.label,
      cloudHitW: 72,
      cloudHitH: 20,
    };
  }

  function positionedFromBox(
    node: GraphNode,
    column: GraphColumn,
    box: WordCloudBBox
  ): PositionedGraphNode {
    return {
      ...node,
      x: box.dotX,
      y: box.dotY,
      column,
      labelX: box.textX,
      labelY: box.textY,
      labelTextAnchor: "start",
      cloudFontSize: box.fontSize,
      labelDisplay: box.displayLabel,
      labelLine2: box.displayLine2,
      labelLine1Y: box.line1Y,
      labelLine2Y: box.line2Y,
      cloudHitW: box.w,
      cloudHitH: box.h,
    };
  }

  function placeNode(node: GraphNode, column: GraphColumn): PositionedGraphNode {
    const box = placements.get(node.id);
    const reg = regions.find((r) => r.column === column)!;
    if (!box) return positionedFallback(node, column, reg);
    return positionedFromBox(node, column, box);
  }

  const pageMidX = VIEW_WIDTH / 2;

  /**
   * Left of page center: `text-anchor: end` + dot east of label. Right of center: default `start` + dot west.
   */
  function orientDotTowardsPageCenter(n: PositionedGraphNode): PositionedGraphNode {
    if (n.isHubAnchor) return n;
    if (n.column !== "projects" && n.column !== "writing" && n.column !== "shop") return n;
    const box = placements.get(n.id);
    if (!box) return n;
    const clusterCx = n.x - LINK_DOT_R + n.cloudHitW / 2;
    if (clusterCx >= pageMidX) return n;
    const glyphRight = box.textX + box.textWidth;
    const dotX = glyphRight + LINK_DOT_GAP + LINK_DOT_R;
    return {
      ...n,
      x: dotX,
      labelX: glyphRight,
      labelTextAnchor: "end",
      dotEastOfLabel: true,
      labelGlyphWidth: box.textWidth,
    };
  }

  const hubGraphNode = mainProjects.find((n) => n.id === HUB_PROJECT_NODE_ID);
  const peripheralProjects = mainProjects.filter((n) => n.id !== HUB_PROJECT_NODE_ID);
  const peripheralPositioned = peripheralProjects
    .map((n) => placeNode(n, "projects"))
    .map((n) => orientDotTowardsPageCenter(n));
  const hubPositioned: PositionedGraphNode[] =
    hubGraphNode && projectsHubAnchor
      ? [
          buildHubPositioned(
            hubGraphNode,
            projectsHubAnchor.ax,
            projectsHubAnchor.ay
          ),
        ]
      : [];

  const positioned: PositionedGraphNode[] = [
    ...peripheralPositioned,
    ...hubPositioned,
    ...writings.map((n) => placeNode(n, "writing")).map((n) => orientDotTowardsPageCenter(n)),
    ...shops.map((n) => placeNode(n, "shop")).map((n) => orientDotTowardsPageCenter(n)),
  ];

  const algoDotPositions: Record<string, [number, number]> = {};
  for (const n of positioned) {
    algoDotPositions[n.id] = [n.x, n.y];
  }

  if (defaultLayout.positions.size > 0) {
    applyAbsolutePositionsToPositioned(positioned, defaultLayout.positions);
  } else {
    applyOffsetDeltaToPositioned(positioned, defaultLayout.offsets);
  }

  return {
    positioned,
    links: data.links,
    viewBox: `0 0 ${VIEW_WIDTH} ${totalHeight}`,
    regions,
    algoDotPositions,
    defaultsFingerprint: DEFAULT_OFFSETS_FINGERPRINT,
  };
}
