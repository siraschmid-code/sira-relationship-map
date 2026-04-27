/**
 * Client-only: link highlights + draggable nodes for the test connections SVG. Positions persist
 * in localStorage (per browser). Edge highlight follows the last hovered node until another node
 * is hovered. Shift-click toggles multi-selection; dragging moves every selected node together
 * (Shift-drag from an unselected node pulls the current selection with it). “Reset positions”
 * clears drags and selection.
 */

import { hubFrameLinkAnchor, type HubTitleFrame } from "@/lib/hub-link-anchor";

const STORAGE_KEY = "sira:relationship-map:node-offsets:v1";

const GRAPH_WRAP_SELECTOR = ".connections-graph-wrap";

type WindowWithGraphFlag = Window & { __connectionsGraphNavArmed?: boolean };

function graphWrap(root: SVGSVGElement): Element | null {
  return root.closest(GRAPH_WRAP_SELECTOR);
}

/** One pass per refresh — avoids scanning all groups for every edge. */
function nodeGroupById(root: SVGSVGElement): Map<string, SVGGElement> {
  const m = new Map<string, SVGGElement>();
  for (const el of root.querySelectorAll("g[data-node-id]")) {
    const id = el.getAttribute("data-node-id");
    if (id) m.set(id, el as SVGGElement);
  }
  return m;
}

/** Pointer position in SVG root user space (accounts for viewBox + CSS scale). */
function clientToSvgPoint(
  svg: SVGSVGElement,
  clientX: number,
  clientY: number
): { x: number; y: number } {
  const pt = svg.createSVGPoint();
  pt.x = clientX;
  pt.y = clientY;
  const ctm = svg.getScreenCTM();
  if (!ctm) return { x: clientX, y: clientY };
  return pt.matrixTransform(ctm.inverse());
}

function applyNodeOffset(g: SVGGElement, dx: number, dy: number): void {
  g.dataset.dragDx = String(dx);
  g.dataset.dragDy = String(dy);
  if (dx === 0 && dy === 0) {
    g.removeAttribute("transform");
  } else {
    g.setAttribute("transform", `translate(${dx},${dy})`);
  }
}

function readNodeOffset(g: SVGGElement): { dx: number; dy: number } {
  return {
    dx: Number(g.dataset.dragDx) || 0,
    dy: Number(g.dataset.dragDy) || 0,
  };
}

function dotWorldXY(g: SVGGElement): { x: number; y: number } {
  const bx = Number(g.dataset.baseDotX);
  const by = Number(g.dataset.baseDotY);
  const { dx, dy } = readNodeOffset(g);
  return { x: bx + dx, y: by + dy };
}

function readHubFrame(g: SVGGElement): HubTitleFrame | null {
  const x = g.dataset.hubFrameX;
  const y = g.dataset.hubFrameY;
  const w = g.dataset.hubFrameW;
  const h = g.dataset.hubFrameH;
  if (x == null || y == null || w == null || h == null) return null;
  const nx = Number(x);
  const ny = Number(y);
  const nw = Number(w);
  const nh = Number(h);
  if (![nx, ny, nw, nh].every(Number.isFinite)) return null;
  if (nw <= 0 || nh <= 0) return null;
  return { x: nx, y: ny, w: nw, h: nh };
}

/** Line endpoint: hub attaches to title frame; other nodes use the dot. */
function nodeLinkPoint(g: SVGGElement, other: SVGGElement): { x: number; y: number } {
  const frame = readHubFrame(g);
  if (frame != null) {
    const { dx, dy } = readNodeOffset(g);
    const frameWorld = { ...frame, x: frame.x + dx, y: frame.y + dy };
    const o = dotWorldXY(other);
    return hubFrameLinkAnchor(frameWorld, o.x, o.y);
  }
  return dotWorldXY(g);
}

function refreshEdges(root: SVGSVGElement): void {
  const groups = nodeGroupById(root);
  root.querySelectorAll("line[data-edge]").forEach((line) => {
    if (!(line instanceof SVGLineElement)) return;
    const s = line.getAttribute("data-source");
    const t = line.getAttribute("data-target");
    if (!s || !t) return;
    const ga = groups.get(s);
    const gb = groups.get(t);
    if (!ga || !gb) return;
    const pa = nodeLinkPoint(ga, gb);
    const pb = nodeLinkPoint(gb, ga);
    line.setAttribute("x1", String(pa.x));
    line.setAttribute("y1", String(pa.y));
    line.setAttribute("x2", String(pb.x));
    line.setAttribute("y2", String(pb.y));
  });
}

function adjacencyFromEdges(root: SVGSVGElement): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  root.querySelectorAll("line[data-edge]").forEach((line) => {
    if (!(line instanceof SVGLineElement)) return;
    const s = line.getAttribute("data-source");
    const t = line.getAttribute("data-target");
    if (!s || !t) return;
    if (!out.has(s)) out.set(s, new Set<string>());
    if (!out.has(t)) out.set(t, new Set<string>());
    out.get(s)?.add(t);
    out.get(t)?.add(s);
  });
  return out;
}

function nodeKindById(root: SVGSVGElement): Map<string, string> {
  const out = new Map<string, string>();
  root.querySelectorAll("g[data-node-id]").forEach((el) => {
    if (!(el instanceof SVGGElement)) return;
    const id = el.getAttribute("data-node-id");
    if (!id) return;
    out.set(id, el.getAttribute("data-node-kind") ?? "");
  });
  return out;
}

function activeIdsForHover(
  hoverId: string,
  adjacency: Map<string, Set<string>>,
  kinds: Map<string, string>
): Set<string> {
  const active = new Set<string>([hoverId]);
  const queue: string[] = [hoverId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const curKind = kinds.get(cur) ?? "";
    // Do not traverse outward from non-hover project nodes.
    if (curKind === "project" && cur !== hoverId) continue;
    const neighbors = adjacency.get(cur);
    if (!neighbors) continue;
    for (const nb of neighbors) {
      if (active.has(nb)) continue;
      active.add(nb);
      queue.push(nb);
    }
  }
  return active;
}

function nodeHitRect(g: SVGGElement): { x: number; width: number } {
  const rect = g.querySelector("rect");
  if (rect instanceof SVGRectElement) {
    const x = Number(rect.getAttribute("x"));
    const width = Number(rect.getAttribute("width"));
    if (Number.isFinite(x) && Number.isFinite(width) && width > 0) {
      return { x, width };
    }
  }
  const baseDotX = Number(g.dataset.baseDotX);
  if (Number.isFinite(baseDotX)) return { x: baseDotX - 8, width: 16 };
  return { x: 0, width: 16 };
}

function loadOffsets(root: SVGSVGElement): void {
  try {
    const wrap = graphWrap(root);
    const expectedFp = wrap?.getAttribute("data-defaults-fingerprint") ?? "";
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as {
      fp?: string;
      offsets?: Record<string, [number, number]>;
    };
    if (!parsed.fp || parsed.fp !== expectedFp) {
      localStorage.removeItem(STORAGE_KEY);
      return;
    }
    const offsets = parsed?.offsets;
    if (!offsets || typeof offsets !== "object") return;
    const groups = nodeGroupById(root);
    for (const [id, pair] of Object.entries(offsets)) {
      if (!Array.isArray(pair) || pair.length !== 2) continue;
      const g = groups.get(id);
      if (!g) continue;
      const dx = Number(pair[0]);
      const dy = Number(pair[1]);
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) continue;
      applyNodeOffset(g, dx, dy);
    }
    refreshEdges(root);
  } catch {
    /* ignore corrupt storage */
  }
}

function saveOffsets(root: SVGSVGElement): void {
  const wrap = graphWrap(root);
  const fp = wrap?.getAttribute("data-defaults-fingerprint") ?? "";
  const offsets: Record<string, [number, number]> = {};
  root.querySelectorAll("g[data-node-id]").forEach((el) => {
    if (!(el instanceof SVGGElement)) return;
    const id = el.getAttribute("data-node-id");
    if (!id) return;
    const { dx, dy } = readNodeOffset(el);
    if (dx !== 0 || dy !== 0) offsets[id] = [dx, dy];
  });
  try {
    if (Object.keys(offsets).length === 0) {
      localStorage.removeItem(STORAGE_KEY);
    } else {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ v: 2, fp, offsets })
      );
    }
  } catch {
    /* quota / private mode */
  }
}

function resetOffsets(root: SVGSVGElement): void {
  root.querySelectorAll("g[data-node-id]").forEach((el) => {
    if (!(el instanceof SVGGElement)) return;
    applyNodeOffset(el, 0, 0);
  });
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem("markus:connections-graph:node-offsets:v1");
    localStorage.removeItem("markus:connections-graph:node-offsets:v2");
  } catch {
    /* ignore */
  }
  refreshEdges(root);
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** Build JSON for `src/data/connections-graph-default-offsets.json` using absolute positions. */
function buildDefaultOffsetsDocument(root: SVGSVGElement): string {
  const positions: Record<string, [number, number]> = {};
  const nodeGroups = nodeGroupById(root);
  const ids = [...nodeGroups.keys()].sort((a, b) => a.localeCompare(b));
  for (const id of ids) {
    const g = nodeGroups.get(id);
    if (!g) continue;
    const w = dotWorldXY(g);
    positions[id] = [round1(w.x), round1(w.y)];
  }

  return JSON.stringify({ v: 2, positions }, null, 2) + "\n";
}

async function copyDefaultOffsetsJson(root: SVGSVGElement): Promise<void> {
  const text = buildDefaultOffsetsDocument(root);
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    window.prompt("Copy into sira-relationship-map src/data/connections-graph-default-offsets.json", text);
    return;
  }
}

function isDarkThemeActive(): boolean {
  return (
    document.documentElement.classList.contains("dark") ||
    document.body.classList.contains("dark")
  );
}

function inlineComputedStyles(
  source: Element,
  clone: Element
): void {
  const sourceChildren = Array.from(source.children);
  const cloneChildren = Array.from(clone.children);
  const css = getComputedStyle(source);
  const styleText = Array.from(css)
    .map((prop) => `${prop}:${css.getPropertyValue(prop)};`)
    .join("");
  if (styleText) clone.setAttribute("style", styleText);
  const n = Math.min(sourceChildren.length, cloneChildren.length);
  for (let i = 0; i < n; i++) {
    inlineComputedStyles(sourceChildren[i]!, cloneChildren[i]!);
  }
}

function serializeSvgForExport(root: SVGSVGElement): string {
  const clone = root.cloneNode(true) as SVGSVGElement;
  inlineComputedStyles(root, clone);
  const vb = root.viewBox.baseVal;
  const rendered = root.getBoundingClientRect();
  const width = Math.max(1, Math.round(rendered.width || vb.width || 1));
  const height = Math.max(1, Math.round(rendered.height || vb.height || 1));
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("xmlns:xlink", "http://www.w3.org/1999/xlink");
  clone.setAttribute("width", String(width));
  clone.setAttribute("height", String(height));
  const bg = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  bg.setAttribute("x", String(vb.x));
  bg.setAttribute("y", String(vb.y));
  bg.setAttribute("width", String(vb.width));
  bg.setAttribute("height", String(vb.height));
  bg.setAttribute("fill", isDarkThemeActive() ? "#000000" : "#ffffff");
  clone.insertBefore(bg, clone.firstChild);
  return new XMLSerializer().serializeToString(clone);
}

function triggerDownload(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

async function exportCurrentSvg(root: SVGSVGElement): Promise<void> {
  const text = serializeSvgForExport(root);
  const blob = new Blob([text], { type: "image/svg+xml;charset=utf-8" });
  triggerDownload("relationship-map.svg", blob);
}

async function exportCurrentPng(root: SVGSVGElement): Promise<void> {
  const text = serializeSvgForExport(root);
  const svgBlob = new Blob([text], { type: "image/svg+xml;charset=utf-8" });
  const svgUrl = URL.createObjectURL(svgBlob);
  const img = new Image();
  const rendered = root.getBoundingClientRect();
  const width = Math.max(1, Math.round(rendered.width));
  const height = Math.max(1, Math.round(rendered.height));
  const dpr = Math.max(1, Math.floor(window.devicePixelRatio || 1));
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("Could not rasterize SVG"));
    img.src = svgUrl;
  }).finally(() => {
    URL.revokeObjectURL(svgUrl);
  });
  const canvas = document.createElement("canvas");
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas context unavailable");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.drawImage(img, 0, 0, width, height);
  const pngBlob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => {
      if (b) resolve(b);
      else reject(new Error("Could not create PNG blob"));
    }, "image/png");
  });
  triggerDownload("relationship-map.png", pngBlob);
}

export function initConnectionsGraph(root: SVGSVGElement): void {
  if (root.getAttribute("data-wired") === "1") return;
  root.setAttribute("data-wired", "1");

  const edges = root.querySelectorAll("line[data-edge]");
  const nodes = root.querySelectorAll("g[data-node-id]");
  const adjacency = adjacencyFromEdges(root);
  const kinds = nodeKindById(root);
  const NODE_ACTIVE_CLASS = "connections-graph-node--active";
  const NODE_DIM_CLASS = "connections-graph-node--dim";

  loadOffsets(root);

  function clearHover() {
    root.classList.remove("connections-graph--hover");
    edges.forEach((edge) => {
      edge.classList.remove("connections-graph-line--active");
      edge.classList.remove("connections-graph-line--dim");
    });
    nodes.forEach((node) => {
      node.classList.remove(NODE_ACTIVE_CLASS);
      node.classList.remove(NODE_DIM_CLASS);
    });
  }

  function setHover(nodeId: string) {
    const activeIds = activeIdsForHover(nodeId, adjacency, kinds);
    root.classList.add("connections-graph--hover");
    edges.forEach((edge) => {
      const s = edge.getAttribute("data-source");
      const t = edge.getAttribute("data-target");
      const active = Boolean(
        s &&
          t &&
          activeIds.has(s) &&
          activeIds.has(t)
      );
      edge.classList.toggle("connections-graph-line--active", active);
      edge.classList.toggle("connections-graph-line--dim", !active);
    });
    nodes.forEach((node) => {
      const id = node.getAttribute("data-node-id");
      if (!id) return;
      const active = activeIds.has(id);
      node.classList.toggle(NODE_ACTIVE_CLASS, active);
      node.classList.toggle(NODE_DIM_CLASS, !active);
    });
  }

  const selectedIds = new Set<string>();
  const SELECTED_CLASS = "connections-graph-node--selected";

  function draggableNode(g: SVGGElement): boolean {
    return root.contains(g) && g.hasAttribute("data-base-dot-x");
  }

  function syncSelectionVisual(): void {
    for (const el of root.querySelectorAll("g[data-node-id]")) {
      if (!(el instanceof SVGGElement)) continue;
      const nid = el.getAttribute("data-node-id");
      if (!nid) continue;
      el.classList.toggle(SELECTED_CLASS, selectedIds.has(nid));
    }
  }

  function clearSelection(): void {
    selectedIds.clear();
    syncSelectionVisual();
  }

  nodes.forEach((g) => {
    const id = g.getAttribute("data-node-id");
    if (!id) return;
    g.addEventListener("mouseenter", () => setHover(id));
  });

  /** Drag node groups by pointer; link clicks fire only if the pointer did not move much. */
  let drag:
    | {
        pointerId: number;
        captureTarget: SVGGElement;
        startSvg: { x: number; y: number };
        members: Array<{ g: SVGGElement; startOffset: { dx: number; dy: number } }>;
        /** If set, add this id to `selectedIds` after a real move (shift-union drag). */
        commitUnionId: string | null;
      }
    | undefined;
  let suppressNextClick = false;

  root.addEventListener(
    "pointerdown",
    (e) => {
      if (e.button !== 0) return;
      const g = (e.target as Element | null)?.closest?.("g[data-node-id]");
      if (!(g instanceof SVGGElement) || !root.contains(g)) return;
      if (!g.hasAttribute("data-base-dot-x")) return;
      const id = g.getAttribute("data-node-id");
      if (!id) return;
      if (!e.shiftKey) {
        if (!selectedIds.has(id)) {
          clearSelection();
        }
      }
      const startSvg = clientToSvgPoint(root, e.clientX, e.clientY);
      const byId = nodeGroupById(root);
      const members: Array<{ g: SVGGElement; startOffset: { dx: number; dy: number } }> =
        [];
      let commitUnionId: string | null = null;
      if (
        e.shiftKey &&
        !selectedIds.has(id) &&
        selectedIds.size > 0
      ) {
        commitUnionId = id;
        const union = new Set(selectedIds);
        union.add(id);
        for (const sid of union) {
          const node = byId.get(sid);
          if (!node || !draggableNode(node)) continue;
          members.push({ g: node, startOffset: readNodeOffset(node) });
        }
      } else if (selectedIds.has(id) && selectedIds.size > 0) {
        for (const sid of selectedIds) {
          const node = byId.get(sid);
          if (!node || !draggableNode(node)) continue;
          members.push({ g: node, startOffset: readNodeOffset(node) });
        }
      }
      if (members.length === 0) {
        members.push({ g, startOffset: readNodeOffset(g) });
      }
      drag = {
        pointerId: e.pointerId,
        captureTarget: g,
        startSvg,
        members,
        commitUnionId,
      };
      suppressNextClick = false;
      root.classList.add("connections-graph--dragging");
      try {
        g.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    },
    true
  );

  root.addEventListener(
    "pointermove",
    (e) => {
      if (!drag || e.pointerId !== drag.pointerId) return;
      const p = clientToSvgPoint(root, e.clientX, e.clientY);
      const desiredDdx = p.x - drag.startSvg.x;
      const ddy = p.y - drag.startSvg.y;
      const vb = root.viewBox.baseVal;
      const leftBound = vb.x;
      const rightBound = vb.x + vb.width;
      let minDdx = -Infinity;
      let maxDdx = Infinity;
      for (const m of drag.members) {
        const hb = nodeHitRect(m.g);
        const baseLeft = hb.x + m.startOffset.dx;
        const baseRight = hb.x + hb.width + m.startOffset.dx;
        minDdx = Math.max(minDdx, leftBound - baseLeft);
        maxDdx = Math.min(maxDdx, rightBound - baseRight);
      }
      let ddx = desiredDdx;
      if (minDdx <= maxDdx) {
        ddx = Math.min(maxDdx, Math.max(minDdx, desiredDdx));
      }
      for (const m of drag.members) {
        applyNodeOffset(m.g, m.startOffset.dx + ddx, m.startOffset.dy + ddy);
      }
      refreshEdges(root);
      if (Math.hypot(ddx, ddy) > 4) {
        suppressNextClick = true;
      }
    },
    true
  );

  function endDrag(e: PointerEvent) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    const captureTarget = drag.captureTarget;
    const commitUnionId = drag.commitUnionId;
    const moved = suppressNextClick;
    drag = undefined;
    root.classList.remove("connections-graph--dragging");
    try {
      captureTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    if (commitUnionId && moved) {
      selectedIds.add(commitUnionId);
      syncSelectionVisual();
    }
    saveOffsets(root);
  }

  root.addEventListener("pointerup", endDrag, true);
  root.addEventListener("pointercancel", endDrag, true);

  root.addEventListener(
    "click",
    (e) => {
      if (suppressNextClick) {
        e.preventDefault();
        e.stopPropagation();
        suppressNextClick = false;
        return;
      }
      const hashLink = (e.target as Element | null)?.closest?.('a[href^="#"]');
      if (hashLink instanceof SVGAElement) {
        // Prevent same-page hash navigation from retriggering load-side effects.
        e.preventDefault();
      }
      const clickedNode = (e.target as Element | null)?.closest?.(
        "g[data-node-id]"
      );
      if (!(clickedNode instanceof SVGGElement)) {
        clearSelection();
        clearHover();
      }
      if (e.shiftKey) {
        const g = (e.target as Element | null)?.closest?.("g[data-node-id]");
        if (g instanceof SVGGElement && draggableNode(g)) {
          const nid = g.getAttribute("data-node-id");
          if (nid) {
            if (selectedIds.has(nid)) selectedIds.delete(nid);
            else selectedIds.add(nid);
            syncSelectionVisual();
            e.preventDefault();
            e.stopPropagation();
          }
        }
      }
    },
    true
  );

  document.addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    if (selectedIds.size > 0) clearSelection();
    clearHover();
  });

  const wrap = graphWrap(root);
  const resetBtn = wrap?.querySelector("[data-connections-graph-reset]");
  if (resetBtn instanceof HTMLButtonElement) {
    resetBtn.addEventListener("click", () => {
      resetOffsets(root);
      clearHover();
      clearSelection();
    });
  }

  const copyBtn = wrap?.querySelector("[data-connections-graph-copy-defaults]");
  if (copyBtn instanceof HTMLButtonElement) {
    const label = copyBtn.textContent ?? "Copy layout JSON";
    copyBtn.addEventListener("click", async () => {
      await copyDefaultOffsetsJson(root);
      copyBtn.textContent = "Copied";
      window.setTimeout(() => {
        copyBtn.textContent = label;
      }, 2200);
    });
  }

  const exportSvgBtn = wrap?.querySelector("[data-connections-graph-export-svg]");
  if (exportSvgBtn instanceof HTMLButtonElement) {
    const label = exportSvgBtn.textContent ?? "Export SVG";
    exportSvgBtn.addEventListener("click", async () => {
      try {
        await exportCurrentSvg(root);
        exportSvgBtn.textContent = "Exported";
      } catch {
        exportSvgBtn.textContent = "Failed";
      }
      window.setTimeout(() => {
        exportSvgBtn.textContent = label;
      }, 2200);
    });
  }

  const exportPngBtn = wrap?.querySelector("[data-connections-graph-export-png]");
  if (exportPngBtn instanceof HTMLButtonElement) {
    const label = exportPngBtn.textContent ?? "Export PNG";
    exportPngBtn.addEventListener("click", async () => {
      try {
        await exportCurrentPng(root);
        exportPngBtn.textContent = "Exported";
      } catch {
        exportPngBtn.textContent = "Failed";
      }
      window.setTimeout(() => {
        exportPngBtn.textContent = label;
      }, 2200);
    });
  }
}

export function armConnectionsGraphPageLoad(): void {
  const w = window as WindowWithGraphFlag;
  if (w.__connectionsGraphNavArmed) return;
  w.__connectionsGraphNavArmed = true;
  document.addEventListener("astro:page-load", () => {
    document.querySelectorAll("[data-connections-graph-root]").forEach((el) => {
      if (el instanceof SVGSVGElement) initConnectionsGraph(el);
    });
  });
}

export function bootConnectionsGraphIfPresent(): void {
  document.querySelectorAll("[data-connections-graph-root]").forEach((el) => {
    if (el instanceof SVGSVGElement) initConnectionsGraph(el);
  });
}
