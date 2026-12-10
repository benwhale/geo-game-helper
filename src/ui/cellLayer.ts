import L from "leaflet";
import type { CandidateGrid } from "../core/candidates";

/** Draws the surviving candidate cells of a grid on a canvas. */
export class CellLayer extends L.Layer {
  private canvas?: HTMLCanvasElement;
  private grid: CandidateGrid | null = null;
  constructor(private color = "#0b6bcb") {
    super();
  }

  setGrid(grid: CandidateGrid | null): void {
    this.grid = grid;
    this.redraw();
  }

  onAdd(map: L.Map): this {
    this.canvas = L.DomUtil.create("canvas", "leaflet-zoom-hide") as HTMLCanvasElement;
    this.canvas.style.pointerEvents = "none";
    // Opaque cells on a translucent canvas, so overlapping cells do not show seams.
    this.canvas.style.opacity = "0.35";
    map.getPanes().overlayPane.appendChild(this.canvas);
    map.on("moveend zoomend resize viewreset", this.redraw, this);
    this.redraw();
    return this;
  }

  onRemove(map: L.Map): this {
    map.off("moveend zoomend resize viewreset", this.redraw, this);
    this.canvas?.remove();
    this.canvas = undefined;
    return this;
  }

  redraw(): void {
    const map = (this as unknown as { _map?: L.Map })._map;
    const canvas = this.canvas;
    if (!map || !canvas) return;
    const size = map.getSize();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = size.x * dpr;
    canvas.height = size.y * dpr;
    canvas.style.width = `${size.x}px`;
    canvas.style.height = `${size.y}px`;
    L.DomUtil.setPosition(canvas, map.containerPointToLayerPoint([0, 0]));
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.x, size.y);
    const g = this.grid;
    if (!g) return;
    const center = map.getCenter();
    const mPerPx =
      (40075016.686 * Math.cos((center.lat * Math.PI) / 180)) / Math.pow(2, map.getZoom() + 8);
    const px = Math.max(1, Math.ceil(g.cellM / mPerPx) + 1);
    const bounds = map.getBounds().pad(0.05);
    ctx.fillStyle = this.color;
    for (let i = 0; i < g.size; i++) {
      if (!g.alive[i]) continue;
      const lat = g.lat[i];
      const lon = g.lon[i];
      if (lat < bounds.getSouth() || lat > bounds.getNorth() || lon < bounds.getWest() || lon > bounds.getEast())
        continue;
      const p = map.latLngToContainerPoint([lat, lon]);
      ctx.fillRect(Math.round(p.x - px / 2), Math.round(p.y - px / 2), px, px);
    }
  }
}
