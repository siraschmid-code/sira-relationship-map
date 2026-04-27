export type HubTitleFrame = { x: number; y: number; w: number; h: number };

/**
 * Closest point on the hub title frame (axis-aligned rect) to (ox, oy), for edge endpoints.
 * When (ox, oy) lies inside the rect, snaps to the nearest side.
 */
export function hubFrameLinkAnchor(
  frame: HubTitleFrame,
  ox: number,
  oy: number
): { x: number; y: number } {
  const rx = frame.x;
  const ry = frame.y;
  const rw = frame.w;
  const rh = frame.h;
  const x2 = rx + rw;
  const y2 = ry + rh;
  const cx = Math.max(rx, Math.min(ox, x2));
  const cy = Math.max(ry, Math.min(oy, y2));
  if (Math.abs(cx - ox) > 1e-4 || Math.abs(cy - oy) > 1e-4) {
    return { x: cx, y: cy };
  }
  const mx = rx + rw / 2;
  const my = ry + rh / 2;
  const vx = ox - mx;
  const vy = oy - my;
  if (Math.abs(vx) < 1e-9 && Math.abs(vy) < 1e-9) {
    return { x: mx, y: ry };
  }
  if (Math.abs(vx) >= Math.abs(vy)) {
    return vx >= 0 ? { x: x2, y: oy } : { x: rx, y: oy };
  }
  return vy >= 0 ? { x: ox, y: y2 } : { x: ox, y: ry };
}
