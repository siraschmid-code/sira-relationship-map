/**
 * Build-time word-cloud placement for the test-connections map.
 * Each cluster region gets a spiral-packed cloud; font size reflects link degree.
 */

/** Small dot + gap reserved left of the label (matches “constellation” node style). */
export const LINK_DOT_R = 3.5;
/**
 * Horizontal distance from the dot’s right edge to the label’s left edge (SVG user units).
 * Single knob for dot–text spacing; labels use `text-anchor="start"` at `textX` so this stays exact.
 */
export const LINK_DOT_GAP = 10;
/** Horizontal space reserved for the dot diameter + {@link LINK_DOT_GAP} before text starts. */
export const WORD_CLOUD_LINK_DOT_SPACE = LINK_DOT_R * 2 + LINK_DOT_GAP;

export type WordCloudBBox = {
  /** Line anchor (dot center). */
  dotX: number;
  dotY: number;
  /** Left edge of the first line for SVG `text-anchor="start"`. */
  textX: number;
  /** Vertical center of the label block (matches dot row). */
  textY: number;
  /** First line baseline y when using two lines (`dominant-baseline: middle`). */
  line1Y?: number;
  line2Y?: number;
  /** Combined dot + label bounding width / height (collision + hit target). */
  w: number;
  h: number;
  textWidth: number;
  fontSize: number;
  /** First line (or only line). */
  displayLabel: string;
  /** Second line when the full title is wrapped to two lines. */
  displayLine2?: string;
};

/** Default minimum space between word bounding boxes (wider columns). */
const GAP = 30;

function boxOverlap(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  bx: number,
  by: number,
  bw: number,
  bh: number,
  gap: number
): boolean {
  const dx = aw / 2 + bw / 2 + gap;
  const dy = ah / 2 + bh / 2 + gap;
  return Math.abs(ax - bx) < dx && Math.abs(ay - by) < dy;
}

/** Rough Open Sans width (conservative for semibold / mixed case in SVG). */
export function estimateLabelWidthPx(text: string, fontSize: number): number {
  const w = Math.max(fontSize * 2, text.length * fontSize * 0.64);
  return w + 10;
}

export function estimateLabelHeightPx(fontSize: number): number {
  return fontSize * 1.62;
}

export function buildDegreeMap(
  links: ReadonlyArray<{ source: string; target: string }>
): Map<string, number> {
  const m = new Map<string, number>();
  for (const L of links) {
    m.set(L.source, (m.get(L.source) ?? 0) + 1);
    m.set(L.target, (m.get(L.target) ?? 0) + 1);
  }
  return m;
}

export function fontSizeFromDegree(
  degree: number,
  minDeg: number,
  maxDeg: number,
  minPx: number,
  maxPx: number
): number {
  if (maxDeg <= minDeg) return (minPx + maxPx) / 2;
  const t = (degree - minDeg) / (maxDeg - minDeg);
  const eased = Math.sqrt(Math.max(0, Math.min(1, t)));
  return minPx + eased * (maxPx - minPx);
}

function truncateDisplay(s: string, maxChars: number): string {
  const t = s.trim();
  if (maxChars < 1) return "…";
  if (t.length <= maxChars) return t;
  return `${t.slice(0, Math.max(0, maxChars - 1))}…`;
}

/** Max characters that roughly fit at `fontSize` inside `maxWidthPx`. */
function maxCharsForWidth(maxWidthPx: number, fontSize: number): number {
  const perChar = fontSize * 0.64;
  return Math.max(6, Math.floor((maxWidthPx - fontSize) / perChar));
}

/** Vertical gap between wrapped lines (SVG units). */
const TWO_LINE_GAP = 5;

export function twoLineLabelBlockHeight(fontSize: number): number {
  return 2 * estimateLabelHeightPx(fontSize) + TWO_LINE_GAP;
}

/** Shared by initial placement and {@link applyBoxCenter} after overlap nudges. */
function computeTwoLineYs(
  ccy: number,
  fontSize: number
): { line1Y: number; line2Y: number } {
  const lh = estimateLabelHeightPx(fontSize);
  const blockH = twoLineLabelBlockHeight(fontSize);
  const top = ccy - blockH / 2;
  return {
    line1Y: top + lh / 2,
    line2Y: top + lh + TWO_LINE_GAP + lh / 2,
  };
}

/**
 * Shorten with an ellipsis only until the string fits the pixel budget (last resort).
 */
function trimToFitMaxWidth(s: string, maxPx: number, fontSize: number): string {
  const t = s.trim();
  if (t.length === 0) return t;
  if (estimateLabelWidthPx(t, fontSize) <= maxPx) return t;
  let lo = 1;
  let hi = t.length;
  let best = "…";
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const cand = `${t.slice(0, mid)}…`;
    if (estimateLabelWidthPx(cand, fontSize) <= maxPx) {
      best = cand;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

type TwoLineCand = {
  line1: string;
  line2: string;
  worst: number;
  trunc: number;
};

function twoLineFromWords(
  words: string[],
  maxTextPx: number,
  fontSize: number
): { line1: string; line2: string } | null {
  if (words.length < 2) return null;
  const wpx = (s: string) => estimateLabelWidthPx(s, fontSize);

  const fullFit: TwoLineCand[] = [];
  for (let i = 1; i < words.length; i++) {
    const raw1 = words.slice(0, i).join(" ");
    const raw2 = words.slice(i).join(" ");
    if (wpx(raw1) <= maxTextPx && wpx(raw2) <= maxTextPx) {
      fullFit.push({
        line1: raw1,
        line2: raw2,
        worst: Math.max(wpx(raw1), wpx(raw2)),
        trunc: 0,
      });
    }
  }
  if (fullFit.length > 0) {
    fullFit.sort((a, b) => a.worst - b.worst);
    const c = fullFit[0]!;
    return { line1: c.line1, line2: c.line2 };
  }

  const trimmedFit: TwoLineCand[] = [];
  for (let i = 1; i < words.length; i++) {
    const raw1 = words.slice(0, i).join(" ");
    const raw2 = words.slice(i).join(" ");
    const t1 = trimToFitMaxWidth(raw1, maxTextPx, fontSize);
    const t2 = trimToFitMaxWidth(raw2, maxTextPx, fontSize);
    const t2Core = t2.endsWith("…") ? t2.slice(0, -1) : t2;
    if (!t2Core.length) continue;
    trimmedFit.push({
      line1: t1,
      line2: t2,
      worst: Math.max(wpx(t1), wpx(t2)),
      trunc: (raw1 !== t1 ? 1 : 0) + (raw2 !== t2 ? 1 : 0),
    });
  }
  if (trimmedFit.length === 0) return null;
  trimmedFit.sort((a, b) => a.trunc - b.trunc || a.worst - b.worst);
  const b = trimmedFit[0]!;
  return { line1: b.line1, line2: b.line2 };
}

/** Single token: split near the middle so both halves fit width (no ellipsis). */
function singleWordTwoLines(
  word: string,
  maxTextPx: number,
  fontSize: number
): { line1: string; line2: string } | null {
  if (word.length < 4) return null;
  const wpx = (s: string) => estimateLabelWidthPx(s, fontSize);
  const lo = Math.max(2, Math.floor(word.length / 3));
  const hi = Math.min(word.length - 2, Math.ceil((2 * word.length) / 3));
  let best: { line1: string; line2: string; worst: number } | null = null;
  for (let k = lo; k <= hi; k++) {
    const a = word.slice(0, k);
    const b = word.slice(k);
    if (wpx(a) <= maxTextPx && wpx(b) <= maxTextPx) {
      const worst = Math.max(wpx(a), wpx(b));
      if (!best || worst < best.worst) {
        best = { line1: a, line2: b, worst };
      }
    }
  }
  return best ? { line1: best.line1, line2: best.line2 } : null;
}

/**
 * Prefer the full title on one line; otherwise two lines at word boundaries (full words when
 * they fit); only then minimal ellipsis. Used for every cluster so titles stay readable.
 */
function layoutFromTwoLines(
  line1: string,
  line2: string,
  fontSize: number
): {
  displayLabel: string;
  displayLine2: string;
  textW: number;
  textH: number;
} {
  const textW = Math.max(
    estimateLabelWidthPx(line1, fontSize),
    estimateLabelWidthPx(line2, fontSize)
  );
  return {
    displayLabel: line1,
    displayLine2: line2,
    textW,
    textH: twoLineLabelBlockHeight(fontSize),
  };
}

function pickLabelLayout(
  label: string,
  maxW: number,
  fontSize: number
): {
  displayLabel: string;
  displayLine2?: string;
  textW: number;
  textH: number;
} {
  const trimmed = label.trim();
  const maxTextPx = Math.max(
    48,
    maxW - WORD_CLOUD_LINK_DOT_SPACE - 16
  );
  const singleW = estimateLabelWidthPx(trimmed, fontSize);
  if (singleW <= maxTextPx) {
    return {
      displayLabel: trimmed,
      textW: singleW,
      textH: estimateLabelHeightPx(fontSize),
    };
  }

  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    const two = twoLineFromWords(words, maxTextPx, fontSize);
    if (two) return layoutFromTwoLines(two.line1, two.line2, fontSize);
  } else if (words.length === 1) {
    const one = singleWordTwoLines(words[0]!, maxTextPx, fontSize);
    if (one) return layoutFromTwoLines(one.line1, one.line2, fontSize);
  }

  const maxChars = maxCharsForWidth(maxW, fontSize);
  const displayLabel = truncateDisplay(trimmed, maxChars);
  const textW = estimateLabelWidthPx(displayLabel, fontSize);
  return {
    displayLabel,
    textW,
    textH: estimateLabelHeightPx(fontSize),
  };
}

function clampCenter(
  cx: number,
  cy: number,
  w: number,
  h: number,
  rx: number,
  ry: number,
  rw: number,
  rh: number
): [number, number] {
  const hw = w / 2;
  const hh = h / 2;
  const pad = 6;
  const nx = Math.min(Math.max(cx, rx + hw + pad), rx + rw - hw - pad);
  const ny = Math.min(Math.max(cy, ry + hh + pad), ry + rh - hh - pad);
  return [nx, ny];
}

export type CloudPlaceInput = {
  id: string;
  label: string;
  degree: number;
  fontSize: number;
};

/** Region bounds plus optional spiral tweaks (off-center = livelier clouds). */
export type WordCloudPlacementRegion = {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Shift spiral anchor from geometric center (SVG units). */
  originDx?: number;
  originDy?: number;
  /** Radians added to each word’s spiral start angle. */
  spiralPhase?: number;
  /** Extra space between label collision boxes (optional per-region tuning). */
  collisionGap?: number;
  /**
   * Occupied rectangles (center + full width/height like spiral `placed` entries) so the
   * spiral avoids e.g. a fixed hub label at the region center.
   */
  reservedObstacles?: ReadonlyArray<{
    cx: number;
    cy: number;
    w: number;
    h: number;
  }>;
};

export function clampSpiralOrigin(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  rw: number,
  rh: number
): [number, number] {
  const mx = Math.max(14, rw * 0.13);
  const my = Math.max(14, rh * 0.1);
  return [
    Math.min(Math.max(cx, rx + mx), rx + rw - mx),
    Math.min(Math.max(cy, ry + my), ry + rh - my),
  ];
}

function idJitterRadians(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) {
    h = (h * 31 + id.charCodeAt(i)) >>> 0;
  }
  return (h % 628) * 0.001;
}

function centerOfBox(box: WordCloudBBox): { cx: number; cy: number } {
  return {
    cx: box.dotX - LINK_DOT_R + box.w / 2,
    cy: box.dotY,
  };
}

function applyBoxCenter(box: WordCloudBBox, ccx: number, ccy: number): void {
  const left = ccx - box.w / 2;
  box.dotX = left + LINK_DOT_R;
  box.dotY = ccy;
  box.textX = left + WORD_CLOUD_LINK_DOT_SPACE;
  box.textY = ccy;

  if (box.displayLine2) {
    const ys = computeTwoLineYs(ccy, box.fontSize);
    box.line1Y = ys.line1Y;
    box.line2Y = ys.line2Y;
  } else {
    box.line1Y = undefined;
    box.line2Y = undefined;
  }
}

/**
 * Vertical stack for dense clusters (writing): fixed row spacing, no spiral overlap.
 * Uses the same label metrics and `text-anchor="start"` geometry as {@link placeWordCloudInRegion}.
 */
export function estimateColumnStackHeight(
  items: CloudPlaceInput[],
  regionInnerWidth: number,
  rowGap: number
): number {
  if (items.length === 0) return 120;
  const maxW = Math.max(40, regionInnerWidth - 22);
  const sorted = [...items].sort((a, b) => b.fontSize - a.fontSize);
  const padTop = rowGap * 0.35;
  const padBottom = rowGap * 0.5;
  let sumH = 0;
  for (const item of sorted) {
    const layout = pickLabelLayout(item.label, maxW, item.fontSize);
    const fullH = Math.max(layout.textH, LINK_DOT_R * 2 + 4);
    const fullHPad = fullH * 1.1;
    sumH += fullHPad + rowGap;
  }
  return padTop + sumH - rowGap + padBottom;
}

export function placeColumnStackInRegion(
  items: CloudPlaceInput[],
  region: WordCloudPlacementRegion
): Map<string, WordCloudBBox> {
  const out = new Map<string, WordCloudBBox>();
  if (items.length === 0) return out;

  const rowGap = Math.max(
    16,
    Math.min(26, (region.collisionGap ?? GAP) * 0.42)
  );
  const maxW = Math.max(40, region.width - 22);
  const sorted = [...items].sort((a, b) => b.fontSize - a.fontSize);

  let yTop = region.y + rowGap * 0.35;
  for (const item of sorted) {
    const layout = pickLabelLayout(item.label, maxW, item.fontSize);
    const displayLabel = layout.displayLabel;
    const displayLine2 = layout.displayLine2;
    const textW = layout.textW;
    const textH = layout.textH;
    const fullW = textW + WORD_CLOUD_LINK_DOT_SPACE;
    const fullHRaw = Math.max(textH, LINK_DOT_R * 2 + 4);
    const fullH = fullHRaw * 1.1;
    const ccy = yTop + fullH / 2;
    const ccx = region.x + region.width / 2;
    const left = ccx - fullW / 2;
    const dotX = left + LINK_DOT_R;
    const textX = left + WORD_CLOUD_LINK_DOT_SPACE;

    let line1Y: number | undefined;
    let line2Y: number | undefined;
    if (displayLine2) {
      const ys = computeTwoLineYs(ccy, item.fontSize);
      line1Y = ys.line1Y;
      line2Y = ys.line2Y;
    }

    out.set(item.id, {
      dotX,
      dotY: ccy,
      textX,
      textY: ccy,
      line1Y,
      line2Y,
      w: fullW,
      h: fullH,
      textWidth: textW,
      fontSize: item.fontSize,
      displayLabel,
      displayLine2,
    });

    yTop += fullH + rowGap;
  }

  return out;
}

/** Nudge overlapping pairs apart until boxes clear (same bounds as initial placement). */
function resolveOverlapsInRegion(
  out: Map<string, WordCloudBBox>,
  region: WordCloudPlacementRegion
): void {
  const rx = region.x;
  const ry = region.y;
  const rw = region.width;
  const rh = region.height;
  const gap = region.collisionGap ?? GAP;
  const inflate = 2;
  const push = Math.max(6, gap * 0.14);

  for (let round = 0; round < 260; round++) {
    const boxes = [...out.values()];
    let moved = false;
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const A = boxes[i]!;
        const B = boxes[j]!;
        const ca = centerOfBox(A);
        const cb = centerOfBox(B);
        if (
          !boxOverlap(
            ca.cx,
            ca.cy,
            A.w + inflate,
            A.h + inflate,
            cb.cx,
            cb.cy,
            B.w + inflate,
            B.h + inflate,
            gap
          )
        ) {
          continue;
        }
        let dx = ca.cx - cb.cx;
        let dy = ca.cy - cb.cy;
        const len = Math.hypot(dx, dy);
        if (len < 1e-4) {
          dx = 1;
          dy = 0;
        } else {
          dx /= len;
          dy /= len;
        }
        let nax = ca.cx + dx * push;
        let nay = ca.cy + dy * push;
        let nbx = cb.cx - dx * push;
        let nby = cb.cy - dy * push;
        ;[nax, nay] = clampCenter(
          nax,
          nay,
          A.w,
          A.h,
          rx,
          ry,
          rw,
          rh
        );
        ;[nbx, nby] = clampCenter(
          nbx,
          nby,
          B.w,
          B.h,
          rx,
          ry,
          rw,
          rh
        );
        applyBoxCenter(A, nax, nay);
        applyBoxCenter(B, nbx, nby);
        moved = true;
      }
    }
    if (!moved) break;
  }

  const reserved = region.reservedObstacles;
  if (reserved?.length) {
    for (let round = 0; round < 120; round++) {
      let moved = false;
      for (const box of out.values()) {
        const ca = centerOfBox(box);
        for (const obs of reserved) {
          if (
            !boxOverlap(
              ca.cx,
              ca.cy,
              box.w + inflate,
              box.h + inflate,
              obs.cx,
              obs.cy,
              obs.w + inflate,
              obs.h + inflate,
              gap
            )
          ) {
            continue;
          }
          let dx = ca.cx - obs.cx;
          let dy = ca.cy - obs.cy;
          const len = Math.hypot(dx, dy);
          if (len < 1e-4) {
            dx = 1;
            dy = 0;
          } else {
            dx /= len;
            dy /= len;
          }
          let nax = ca.cx + dx * push;
          let nay = ca.cy + dy * push;
          ;[nax, nay] = clampCenter(nax, nay, box.w, box.h, rx, ry, rw, rh);
          applyBoxCenter(box, nax, nay);
          moved = true;
        }
      }
      if (!moved) break;
    }
  }
}

/**
 * Spiral placement from a (possibly off-center) anchor; largest items first.
 */
export function placeWordCloudInRegion(
  items: CloudPlaceInput[],
  region: WordCloudPlacementRegion
): Map<string, WordCloudBBox> {
  const out = new Map<string, WordCloudBBox>();
  if (items.length === 0) return out;

  const gap = region.collisionGap ?? GAP;
  const sorted = [...items].sort((a, b) => b.fontSize - a.fontSize);
  const placed: Array<{ cx: number; cy: number; w: number; h: number }> = [
    ...(region.reservedObstacles ?? []).map((o) => ({
      cx: o.cx,
      cy: o.cy,
      w: o.w,
      h: o.h,
    })),
  ];

  let cx0 =
    region.x +
    region.width / 2 +
    (region.originDx ?? 0);
  let cy0 =
    region.y +
    region.height / 2 +
    (region.originDy ?? 0);
  ;[cx0, cy0] = clampSpiralOrigin(
    cx0,
    cy0,
    region.x,
    region.y,
    region.width,
    region.height
  );

  const bandPhase = region.spiralPhase ?? 0;
  const maxW = Math.max(40, region.width - 22);

  sorted.forEach((item, wordIndex) => {
    const layout = pickLabelLayout(item.label, maxW, item.fontSize);
    const displayLabel = layout.displayLabel;
    const displayLine2 = layout.displayLine2;
    const textW = layout.textW;
    const textH = layout.textH;
    const fullW = textW + WORD_CLOUD_LINK_DOT_SPACE;
    const fullH = Math.max(textH, LINK_DOT_R * 2 + 4);

    let angle =
      bandPhase +
      wordIndex * 0.62 +
      idJitterRadians(item.id);
    let radius = wordIndex * 4.5;
    const maxAttempts = 12000;
    let best: { cx: number; cy: number } | null = null;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      let px = cx0 + Math.cos(angle) * radius;
      let py = cy0 + Math.sin(angle) * radius;
      ;[px, py] = clampCenter(
        px,
        py,
        fullW,
        fullH,
        region.x,
        region.y,
        region.width,
        region.height
      );

      const hit = placed.some((p) =>
        boxOverlap(px, py, fullW, fullH, p.cx, p.cy, p.w, p.h, gap)
      );
      if (!hit) {
        best = { cx: px, cy: py };
        break;
      }
      angle += 0.4 + (item.id.length % 7) * 0.012;
      radius += 0.58;
    }

    if (best === null) {
      const stepX = Math.max(fullW + gap * 1.5, 72);
      const stepY = Math.max(fullH + gap * 1.25, 18);
      outer: for (
        let py = region.y + fullH / 2 + gap;
        py <= region.y + region.height - fullH / 2 - gap;
        py += stepY * 0.72
      ) {
        for (
          let px = region.x + fullW / 2 + gap;
          px <= region.x + region.width - fullW / 2 - gap;
          px += stepX * 0.62
        ) {
          let gx = px;
          let gy = py;
          ;[gx, gy] = clampCenter(
            gx,
            gy,
            fullW,
            fullH,
            region.x,
            region.y,
            region.width,
            region.height
          );
          const hitG = placed.some((p) =>
            boxOverlap(gx, gy, fullW, fullH, p.cx, p.cy, p.w, p.h, gap)
          );
          if (!hitG) {
            best = { cx: gx, cy: gy };
            break outer;
          }
        }
      }
    }

    if (best === null) {
      let lx = region.x + region.width - fullW / 2 - gap;
      let ly = region.y + region.height - fullH / 2 - gap;
      ;[lx, ly] = clampCenter(
        lx,
        ly,
        fullW,
        fullH,
        region.x,
        region.y,
        region.width,
        region.height
      );
      for (let tries = 0; tries < 600; tries++) {
        const hit = placed.some((p) =>
          boxOverlap(lx, ly, fullW, fullH, p.cx, p.cy, p.w, p.h, gap)
        );
        if (!hit) break;
        ly -= Math.max(10, fullH * 0.4);
        ;[lx, ly] = clampCenter(
          lx,
          ly,
          fullW,
          fullH,
          region.x,
          region.y,
          region.width,
          region.height
        );
      }
      best = { cx: lx, cy: ly };
    }

    const ccx = best.cx;
    const ccy = best.cy;
    placed.push({ cx: ccx, cy: ccy, w: fullW, h: fullH });

    const left = ccx - fullW / 2;
    const dotX = left + LINK_DOT_R;
    const textX = left + WORD_CLOUD_LINK_DOT_SPACE;

    let line1Y: number | undefined;
    let line2Y: number | undefined;
    if (displayLine2) {
      const ys = computeTwoLineYs(ccy, item.fontSize);
      line1Y = ys.line1Y;
      line2Y = ys.line2Y;
    }

    out.set(item.id, {
      dotX,
      dotY: ccy,
      textX,
      textY: ccy,
      line1Y,
      line2Y,
      w: fullW,
      h: fullH,
      textWidth: textW,
      fontSize: item.fontSize,
      displayLabel,
      displayLine2,
    });
  });

  resolveOverlapsInRegion(out, region);
  return out;
}
