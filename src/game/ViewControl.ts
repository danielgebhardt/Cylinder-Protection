import * as Phaser from 'phaser';
import { W, H, RES, DEPTH } from '../config';
import type { Pt } from '../util';

/** Furthest zoom-in (1 = the whole 1280x720 map on screen). */
export const MAX_ZOOM = 2.25;
/** A pointer that moves less than this (CSS px) between down and up is a tap, not a drag. */
const TAP_SLOP = 10;
/** About half a fingertip, in CSS px: how far a tap may be nudged to reach a legal spot. */
export const FINGER_R = 22;

interface Touch { x: number; y: number; downX: number; downY: number; onObject: boolean; moved: boolean }

/** True when a pointerup is a tap (it didn't travel far since its pointerdown). */
export function isTap(scene: Phaser.Scene, p: Phaser.Input.Pointer): boolean {
  const slop = TAP_SLOP * scene.scale.displayScale.x;
  return Math.hypot(p.x - p.downX, p.y - p.downY) <= slop;
}

/**
 * Phone view for the battle scene: a main camera that zooms (1 to MAX_ZOOM) and pans over the map,
 * and a fixed UI camera for the HUD. Every frame, objects with depth >= DEPTH.hud are drawn (and hit
 * tested) by the UI camera only, everything else by the main camera only.
 *
 * Gestures: one-finger / mouse drag pans, two-finger pinch zooms around the fingers, the mouse
 * wheel zooms around the cursor. A pointerup that hardly moved is reported through onTap with the
 * world point under it.
 */
export class ViewControl {
  readonly ui: Phaser.Cameras.Scene2D.Camera;
  private readonly main: Phaser.Cameras.Scene2D.Camera;
  /** Zoom relative to the whole-map view; the main camera's zoom is RES * z. */
  z = 1;
  /** World coordinates of the visible area's top-left corner. */
  private left = 0;
  private top = 0;
  private touches = new Map<number, Touch>();
  private pinch: { d0: number; z0: number; wx: number; wy: number } | null = null;
  /** A multi-finger gesture happened since the first finger went down: no tap until all lift. */
  private gestured = false;
  private markers: Phaser.GameObjects.Graphics;

  /** A tap that didn't start on an interactive object: world point, and screen point in HUD units. */
  onTap: (wx: number, wy: number, ux: number, uy: number) => void = () => {};
  /** Enemies to point at from the screen edge when they are out of view. */
  offscreen: () => { x: number; y: number; boss: boolean }[] = () => [];

  constructor(private scene: Phaser.Scene) {
    this.main = scene.cameras.main;
    this.main.setBounds(0, 0, W, H);
    this.ui = scene.cameras.add(0, 0, this.main.width, this.main.height, false, 'ui');
    this.ui.setZoom(RES);
    this.ui.centerOn(W / 2, H / 2);
    this.markers = scene.add.graphics().setDepth(DEPTH.hud);

    const inp = scene.input;
    inp.on('pointerdown', this.down, this);
    inp.on('pointermove', this.move, this);
    inp.on('pointerup', this.up, this);
    inp.on('pointerupoutside', this.cancel, this);
    inp.on('wheel', this.wheel, this);
    scene.events.on('prerender', this.prerender, this);
    scene.events.once('shutdown', () => {
      inp.off('pointerdown', this.down, this);
      inp.off('pointermove', this.move, this);
      inp.off('pointerup', this.up, this);
      inp.off('pointerupoutside', this.cancel, this);
      inp.off('wheel', this.wheel, this);
      scene.events.off('prerender', this.prerender, this);
    });
    this.apply();
  }

  /** CSS px per world unit at z = 1 (about 0.54 on a landscape phone, 1 on a 1280-wide window). */
  get cssScale(): number {
    return RES / this.scene.scale.displayScale.x;
  }

  /** World units covered by `css` CSS pixels at the current zoom. */
  worldSpan(css: number): number {
    return css / (this.cssScale * this.z);
  }

  /** The visible part of the world. */
  get view(): Phaser.Geom.Rectangle {
    return new Phaser.Geom.Rectangle(this.left, this.top, W / this.z, H / this.z);
  }

  /** Small screens start zoomed in on `focus`; tablets and desktop see the whole map. */
  initialView(focus: Pt): void {
    const s = this.cssScale;
    if (s >= 0.75) return;
    this.setZoom(Phaser.Math.Clamp(0.85 / s, 1, MAX_ZOOM));
    this.centerOn(focus.x, focus.y);
  }

  centerOn(x: number, y: number): void {
    this.left = x - W / this.z / 2;
    this.top = y - H / this.z / 2;
    this.apply();
  }

  /** Canvas pixels -> world. */
  toWorld(sx: number, sy: number): Pt {
    const k = RES * this.z;
    return { x: this.left + sx / k, y: this.top + sy / k };
  }

  /** World -> HUD units (the UI camera's 1280x720 space). */
  toScreen(wx: number, wy: number): Pt {
    return { x: (wx - this.left) * this.z, y: (wy - this.top) * this.z };
  }

  /** Set the zoom, keeping the world point under canvas pixel (sx, sy) fixed (default: centre). */
  setZoom(z: number, sx = (W * RES) / 2, sy = (H * RES) / 2): void {
    const w = this.toWorld(sx, sy);
    this.z = Phaser.Math.Clamp(z, 1, MAX_ZOOM);
    const k = RES * this.z;
    this.left = w.x - sx / k;
    this.top = w.y - sy / k;
    this.apply();
  }

  private apply(): void {
    this.left = Phaser.Math.Clamp(this.left, 0, W - W / this.z);
    this.top = Phaser.Math.Clamp(this.top, 0, H - H / this.z);
    const cam = this.main;
    const zoom = RES * this.z;
    cam.setZoom(zoom);
    // Phaser zooms around the camera's centre: worldView.x = scrollX + width/2 - width/(2*zoom)
    cam.setScroll(this.left - (cam.width / 2) * (1 - 1 / zoom), this.top - (cam.height / 2) * (1 - 1 / zoom));
  }

  /* ---------------------------------------------------------------- */
  /* Gestures                                                          */
  /* ---------------------------------------------------------------- */

  private down(p: Phaser.Input.Pointer, over: Phaser.GameObjects.GameObject[]): void {
    this.touches.set(p.id, { x: p.x, y: p.y, downX: p.x, downY: p.y, onObject: over.length > 0, moved: false });
    if (this.touches.size >= 2) { this.gestured = true; this.startPinch(); }
  }

  private startPinch(): void {
    const [a, b] = [...this.touches.values()];
    const mid = this.toWorld((a.x + b.x) / 2, (a.y + b.y) / 2);
    this.pinch = { d0: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), z0: this.z, wx: mid.x, wy: mid.y };
  }

  private move(p: Phaser.Input.Pointer): void {
    const t = this.touches.get(p.id);
    if (!t || !p.isDown) return;
    const dx = p.x - t.x, dy = p.y - t.y;
    t.x = p.x; t.y = p.y;
    if (!t.moved && Math.hypot(p.x - t.downX, p.y - t.downY) > TAP_SLOP * this.scene.scale.displayScale.x) t.moved = true;
    if (this.pinch && this.touches.size >= 2) {
      const [a, b] = [...this.touches.values()];
      const d = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      this.z = Phaser.Math.Clamp(this.pinch.z0 * (d / this.pinch.d0), 1, MAX_ZOOM);
      // keep the world point that started under the fingers' midpoint under it (this also pans)
      const k = RES * this.z;
      this.left = this.pinch.wx - (a.x + b.x) / 2 / k;
      this.top = this.pinch.wy - (a.y + b.y) / 2 / k;
      this.apply();
      return;
    }
    if (t.onObject || !t.moved) return;
    const k = RES * this.z;
    this.left -= dx / k;
    this.top -= dy / k;
    this.apply();
  }

  private up(p: Phaser.Input.Pointer, over: Phaser.GameObjects.GameObject[]): void {
    const t = this.touches.get(p.id);
    this.release(p);
    if (!t || t.onObject || t.moved || this.gestured || over.length > 0) {
      if (this.touches.size === 0) this.gestured = false;
      return;
    }
    const w = this.toWorld(p.x, p.y);
    this.onTap(w.x, w.y, p.x / RES, p.y / RES);
  }

  private cancel(p: Phaser.Input.Pointer): void {
    this.release(p);
    if (this.touches.size === 0) this.gestured = false;
  }

  private release(p: Phaser.Input.Pointer): void {
    this.touches.delete(p.id);
    if (this.touches.size < 2) this.pinch = null;
    // the finger left behind after a pinch keeps panning from where it is now
    for (const t of this.touches.values()) t.moved = true;
  }

  private wheel(p: Phaser.Input.Pointer, _over: unknown, _dx: number, dy: number): void {
    this.setZoom(this.z * Math.pow(1.0015, -dy), p.x, p.y);
  }

  /* ---------------------------------------------------------------- */
  /* Per frame                                                         */
  /* ---------------------------------------------------------------- */

  private prerender(): void {
    const mainId = this.main.id, uiId = this.ui.id;
    for (const o of this.scene.children.list) {
      const depth = (o as unknown as { depth: number }).depth;
      o.cameraFilter = depth >= DEPTH.hud ? mainId : uiId;
    }
    this.drawMarkers();
  }

  /** Small arrows at the screen edge pointing at enemies outside the zoomed-in view. */
  private drawMarkers(): void {
    const g = this.markers;
    g.clear();
    if (this.z <= 1.001) return;
    const v = this.view;
    // sized in CSS px so they read on a phone: about 9 px (bosses 13 px) from centre to tip
    const unit = 1 / this.scene.scale.displayScale.x * RES;   // CSS px per HUD unit
    const cx = W / 2, cy = H / 2, m = 14 / unit + 4;
    for (const e of this.offscreen()) {
      if (v.contains(e.x, e.y - 20)) continue;
      const s = this.toScreen(e.x, e.y - 20);
      const dx = s.x - cx, dy = s.y - cy;
      const f = Math.min((cx - m) / Math.max(1e-6, Math.abs(dx)), (cy - m) / Math.max(1e-6, Math.abs(dy)));
      const x = cx + dx * f, y = cy + dy * f;
      const a = Math.atan2(dy, dx);
      const r = (e.boss ? 13 : 9) / unit;
      const tip = (k: number, rot: number) => ({ x: x + Math.cos(a + rot) * r * k, y: y + Math.sin(a + rot) * r * k });
      const p0 = tip(1, 0), p1 = tip(0.9, 2.4), p2 = tip(0.9, -2.4);
      g.fillStyle(0x0a0f1a, 0.65); g.fillCircle(x, y, r * 1.15);
      g.lineStyle(1.5 / unit, e.boss ? 0xff5ab0 : 0xc08cff, 0.8); g.strokeCircle(x, y, r * 1.15);
      g.fillStyle(e.boss ? 0xff5ab0 : 0xc08cff, 0.95);
      g.fillTriangle(p0.x, p0.y, p1.x, p1.y, p2.x, p2.y);
    }
  }
}
