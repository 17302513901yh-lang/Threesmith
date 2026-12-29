import { closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { assertNoLinks, insideDir } from "../project/names.js";
import { contactSheet } from "./capture.js";
import type { Issue } from "./check.js";
import { settle } from "./clock.js";
import { placeOf } from "./look.js";
import type { PageOptions } from "./page.js";
import { openRunPage, runSteps } from "./play.js";
import { encodePng, type Image } from "./png.js";
import type { PlayStep } from "./steps.js";
import { formatIssues, round, safeName, signed } from "./util.js";
import { makeStateDir } from "../project/journal.js";

/**
 * The page against a picture it should look like (concept art, a photo, a screenshot of another game), in numbers an
 * agent can act on: how much lighter or darker, warmer or cooler, flatter or busier it is, which colours of the
 * reference are missing and where, which part of the frame is furthest off, and whether the camera should move.
 * A baseline (three_check) asks "is it still the same picture"; this asks "how far is it from that one, and what
 * brings it closer". All from the pixels, in OKLab (distances there follow what the eye sees); no model. The score is
 * for comparing one attempt with the next, not a grade of the art.
 */

export interface ReferenceOptions extends PageOptions {
  /** The picture: a .png, .jpg, .webp, .gif, .avif or .bmp file. */
  image: string;
  /** ms to let the scene run (default 1500). */
  wait?: number;
  steps?: PlayStep[];
  /** Fail below this score. */
  min?: number;
  /** Keep the score, to say next time what changed (default true). */
  save?: boolean;
}

export interface PaletteColor {
  hex: string;
  /** Share of the picture, 0..1. */
  share: number;
  place: string;
  lab: Lab;
}

export type Lab = [number, number, number];

export interface ReferenceFinding {
  kind: "framing" | "light" | "contrast" | "warmth" | "tint" | "saturation" | "missing-colour" | "extra-colour" | "region" | "detail";
  /** How much it weighs, to order them. */
  weight: number;
  message: string;
  fix: string;
}

export interface ReferenceReport {
  /** 0..100, from the parts. */
  score: number;
  parts: { light: number; colour: number; layout: number; detail: number };
  reference: { palette: PaletteColor[]; lightness: number };
  page: { palette: PaletteColor[]; lightness: number };
  findings: ReferenceFinding[];
}

export interface ReferenceResult {
  ok: boolean;
  url: string;
  image: string;
  report?: ReferenceReport;
  /** The score of the last run against this picture. */
  before?: number;
  min?: number;
  issues: Issue[];
  /** Reference, page and the distance between them, side by side. */
  sheet?: Buffer;
  sheetFile?: string;
}

const toLinear = Float64Array.from({ length: 256 }, (_, i) => (i / 255 <= 0.04045 ? i / 255 / 12.92 : ((i / 255 + 0.055) / 1.055) ** 2.4));

/** sRGB bytes to OKLab (Björn Ottosson's matrices). */
export function oklab(r: number, g: number, b: number): Lab {
  const [R, G, B] = [toLinear[r]!, toLinear[g]!, toLinear[b]!];
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

function hexOf([L, a, b]: Lab): string {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const byte = (x: number) => {
    const v = x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
    return Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0");
  };
  return `#${byte(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s)}${byte(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s)}${byte(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)}`;
}

const far = (a: Lab, b: Lab): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Box-filtered to w x h, as OKLab per cell. */
function labGrid(img: Image, w: number, h: number): Lab[] {
  const out: Lab[] = [];
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor((y * img.height) / h);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * img.height) / h));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor((x * img.width) / w);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * img.width) / w));
      let [L, a, b, n] = [0, 0, 0, 0];
      for (let j = y0; j < y1; j++) {
        for (let i = x0; i < x1; i++) {
          const o = (j * img.width + i) * 4;
          const c = oklab(img.data[o]!, img.data[o + 1]!, img.data[o + 2]!);
          L += c[0];
          a += c[1];
          b += c[2];
          n++;
        }
      }
      out.push([L / n, a / n, b / n]);
    }
  }
  return out;
}

/** The main colours: k-means in OKLab from the points furthest apart, so the same picture gives the same palette. */
export function palette(px: readonly Lab[], width: number, k = 6): PaletteColor[] {
  if (!px.length) return [];
  const height = px.length / width;
  const mean = px.reduce<Lab>((s, c) => [s[0] + c[0] / px.length, s[1] + c[1] / px.length, s[2] + c[2] / px.length], [0, 0, 0]);
  const near = px.map((c) => far(c, mean));
  let centers: Lab[] = [px[near.indexOf(Math.min(...near))]!];
  const gap = px.map((c) => far(c, centers[0]!));
  while (centers.length < k) {
    let best = 0;
    for (let i = 1; i < gap.length; i++) if (gap[i]! > gap[best]!) best = i;
    if (gap[best]! < 0.04) break;
    const c = px[best]!;
    centers.push(c);
    for (let i = 0; i < gap.length; i++) gap[i] = Math.min(gap[i]!, far(px[i]!, c));
  }
  let sums: number[][] = [];
  for (let round_ = 0; round_ < 12; round_++) {
    sums = centers.map(() => [0, 0, 0, 0, 0, 0]);
    px.forEach((c, i) => {
      let at = 0;
      let d = Infinity;
      centers.forEach((q, j) => {
        const e = far(c, q);
        if (e < d) [d, at] = [e, j];
      });
      const s = sums[at]!;
      s[0]! += c[0];
      s[1]! += c[1];
      s[2]! += c[2];
      s[3]!++;
      s[4]! += (i % width) + 0.5;
      s[5]! += Math.floor(i / width) + 0.5;
    });
    centers = centers.map((c, j) => (sums[j]![3] ? [sums[j]![0]! / sums[j]![3]!, sums[j]![1]! / sums[j]![3]!, sums[j]![2]! / sums[j]![3]!] : c));
  }
  return centers
    .map((lab, j) => ({ lab, n: sums[j]![3]!, x: sums[j]![4]!, y: sums[j]![5]! }))
    .filter((c) => c.n > 0)
    .sort((a, b) => b.n - a.n)
    .map((c) => ({ hex: hexOf(c.lab), share: round(c.n / px.length, 3), place: c.n / px.length > 0.6 ? "most of the frame" : placeOf([c.x / c.n / width, c.y / c.n / height]), lab: c.lab }));
}

/** Strength of the lightness edges per cell. */
function edges(g: readonly Lab[], w: number, h: number): Float64Array {
  const e = new Float64Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) e[y * w + x] = Math.hypot(g[y * w + x + 1]![0] - g[y * w + x - 1]![0], g[(y + 1) * w + x]![0] - g[(y - 1) * w + x]![0]);
  return e;
}

export interface Framing {
  /** How much larger the page's picture must be drawn, and how far it must move (share of the frame), to line up. */
  scale: number;
  dx: number;
  dy: number;
  /** Correlation of the edges now and lined up, -1..1. */
  now: number;
  best: number;
}

/** Correlation of the reference's edges with the page's, the page's drawn `s` times as large and moved by (ox, oy) cells. */
function correlation(ref: Float64Array, page: Float64Array, w: number, h: number): (s: number, ox: number, oy: number) => number {
  const n = w * h;
  const mr = ref.reduce((a, x) => a + x, 0) / n;
  const dr = Math.sqrt(ref.reduce((a, x) => a + (x - mr) ** 2, 0));
  return (s, ox, oy) => {
    let [sum, sq, cross] = [0, 0, 0];
    for (let y = 0; y < h; y++) {
      const v = Math.round((y - h / 2 - oy) / s + h / 2);
      if (v < 0 || v >= h) continue;
      for (let x = 0; x < w; x++) {
        const u = Math.round((x - w / 2 - ox) / s + w / 2);
        if (u < 0 || u >= w) continue;
        const p = page[v * w + u]!;
        sum += p;
        sq += p * p;
        cross += p * ref[y * w + x]!;
      }
    }
    const dp = Math.sqrt(Math.max(0, sq - (sum * sum) / n));
    return dr > 1e-9 && dp > 1e-9 ? (cross - mr * sum) / (dr * dp) : 0;
  };
}

/** Half the size, each cell the mean of four. */
function halve(e: Float64Array, w: number, h: number): Float64Array {
  const [W, H] = [w >> 1, h >> 1];
  const out = new Float64Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) out[y * W + x] = (e[2 * y * w + 2 * x]! + e[2 * y * w + 2 * x + 1]! + e[(2 * y + 1) * w + 2 * x]! + e[(2 * y + 1) * w + 2 * x + 1]!) / 4;
  return out;
}

/** Finds the zoom and shift of the page's picture that puts its edges on those of the reference: all of them at half size, then the exact cell. */
export function findFraming(ref: Float64Array, page: Float64Array, w: number, h: number): Framing {
  const [W, H] = [w >> 1, h >> 1];
  const rough = correlation(halve(ref, w, h), halve(page, w, h), W, H);
  const [mx, my] = [Math.round(W * 0.25), Math.round(H * 0.25)];
  const tops = [1, 0.6, 0.7, 0.8, 0.9, 1.11, 1.25, 1.43, 1.67].map((s) => {
    let top = { s, ox: 0, oy: 0, c: rough(s, 0, 0) };
    for (let oy = -my; oy <= my; oy++) {
      for (let ox = -mx; ox <= mx; ox++) {
        const c = rough(s, ox, oy);
        if (c > top.c + 1e-9) top = { s, ox, oy, c };
      }
    }
    return top;
  });
  const fine = correlation(ref, page, w, h);
  const now = fine(1, 0, 0);
  let best: Framing = { scale: 1, dx: 0, dy: 0, now, best: now };
  for (const t of tops.sort((a, b) => b.c - a.c).slice(0, 3)) {
    for (let oy = t.oy * 2 - 2; oy <= t.oy * 2 + 2; oy++) {
      for (let ox = t.ox * 2 - 2; ox <= t.ox * 2 + 2; ox++) {
        const c = fine(t.s, ox, oy);
        if (c > best.best + 1e-9) best = { scale: t.s, dx: ox / w, dy: oy / h, now, best: c };
      }
    }
  }
  return best;
}

const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));
const pct = (v: number): string => `${Math.round(v * 100)}%`;

/** Compares two pictures (any sizes; both are stretched to the same grid). Pure. */
export function compareReference(ref: Image, page: Image): ReferenceReport {
  const W = 64;
  const H = Math.max(16, Math.min(128, Math.round((W * ref.height) / ref.width)));
  const a = labGrid(ref, W, H);
  const b = labGrid(page, W, H);
  const n = W * H;
  const stats = (g: Lab[]) => {
    const L = g.map((c) => c[0]).sort((x, y) => x - y);
    const at = (q: number) => L[Math.min(n - 1, Math.floor(q * n))]!;
    const m = (i: 0 | 1 | 2) => g.reduce((s, c) => s + c[i], 0) / n;
    return { L: m(0), a: m(1), b: m(2), range: at(0.95) - at(0.05), chroma: g.reduce((s, c) => s + Math.hypot(c[1], c[2]), 0) / n };
  };
  const linear = (img: Image) => {
    let s = 0;
    for (let i = 0; i < img.data.length; i += 4) s += 0.2126 * toLinear[img.data[i]!]! + 0.7152 * toLinear[img.data[i + 1]!]! + 0.0722 * toLinear[img.data[i + 2]!]!;
    return s / (img.data.length / 4);
  };
  const [A, B] = [stats(a), stats(b)];
  const [pa, pb] = [palette(a, W), palette(b, W)];
  const findings: ReferenceFinding[] = [];
  const add = (kind: ReferenceFinding["kind"], weight: number, message: string, fix: string) => findings.push({ kind, weight, message, fix });

  // light
  const dL = B.L - A.L;
  const gain = linear(ref) / Math.max(1e-4, linear(page));
  if (Math.abs(dL) > 0.05) {
    const by = gain > 20 ? "far" : gain < 0.05 ? "far" : `about x${gain >= 1 ? round(gain, 1) : round(gain, 2)}`;
    add("light", Math.abs(dL) * 3, `The page is ${dL < 0 ? "darker" : "lighter"} than the reference (lightness ${round(B.L)} against ${round(A.L)}).`, `${dL < 0 ? "Raise" : "Lower"} the light ${by}: renderer.toneMappingExposure for all of it, or the intensity of the lights; the background and fog colour count too.`);
  }
  const dR = B.range - A.range;
  if (Math.abs(dR) > 0.12) add("contrast", Math.abs(dR) * 1.5, `The page has ${dR < 0 ? "less" : "more"} contrast (lightness range ${round(B.range)} against ${round(A.range)}).`, dR < 0 ? "Make the key light stronger and the fill (ambient, hemisphere, environment) weaker; add shadows and darker darks." : "Raise the fill light (hemisphere, environment) or lower the key light; fog also lifts the darks.");
  const dW = B.b - A.b;
  if (Math.abs(dW) > 0.018) add("warmth", Math.abs(dW) * 8, `The page is ${dW < 0 ? "cooler (bluer)" : "warmer (yellower)"} than the reference.`, `Tint the ${dW < 0 ? "key light warmer (towards 0xffd9a8)" : "key light or the sky cooler (towards 0xa8c8ff)"}, and check the background, fog and hemisphere colours.`);
  const dT = B.a - A.a;
  if (Math.abs(dT) > 0.018) add("tint", Math.abs(dT) * 8, `The page is ${dT < 0 ? "greener" : "redder"} than the reference.`, "Correct the colours of the largest surfaces first (see the palettes), then the light.");
  const dC = B.chroma - A.chroma;
  if (Math.abs(dC) > 0.025 && (dC < 0 || B.chroma > A.chroma * 1.3)) add("saturation", Math.abs(dC) * 5, `The colours are ${dC < 0 ? "duller" : "more saturated"} (mean chroma ${round(B.chroma, 3)} against ${round(A.chroma, 3)}).`, dC < 0 ? "Use more saturated material colours; ACESFilmic tone mapping also greys colours, AgX and Neutral less so. A colour texture without SRGBColorSpace looks washed out." : "Use greyer material colours and whiter lights.");

  // palettes: what the reference has and the page has not, and the other way round
  const nearest = (c: PaletteColor, p: PaletteColor[]) => p.reduce<{ d: number; c?: PaletteColor }>((m, x) => (far(c.lab, x.lab) < m.d ? { d: far(c.lab, x.lab), c: x } : m), { d: Infinity });
  for (const c of pa) {
    const q = nearest(c, pb);
    if (c.share >= 0.04 && q.d > 0.12) add("missing-colour", c.share + q.d * 0.5, `${c.hex} covers ${pct(c.share)} of the reference (${c.place}) and the page has nothing like it (the nearest is ${q.c?.hex ?? "none"}).`, "Give the surface that belongs there this colour, or add what is missing.");
  }
  for (const c of pb) {
    const q = nearest(c, pa);
    if (c.share >= 0.08 && q.d > 0.12) add("extra-colour", c.share * 0.8 + q.d * 0.4, `${c.hex} covers ${pct(c.share)} of the page (${c.place}) and is not in the reference (the nearest there is ${q.c?.hex ?? "none"}).`, `Change that surface towards ${q.c?.hex ?? "the reference"}, or make it smaller in the frame.`);
  }
  const match = (p: PaletteColor[], q: PaletteColor[]) => p.reduce((s, c) => s + c.share * clamp01(1 - nearest(c, q).d / 0.25), 0) / Math.max(1e-6, p.reduce((s, c) => s + c.share, 0));

  // where
  const places = ["top left", "top", "top right", "left", "centre", "right", "bottom left", "bottom", "bottom right"];
  const cells = places.map((place, i) => {
    const [cx, cy] = [i % 3, Math.floor(i / 3)];
    const s = { d: 0, n: 0, a: [0, 0, 0] as Lab, b: [0, 0, 0] as Lab };
    for (let y = Math.floor((cy * H) / 3); y < Math.floor(((cy + 1) * H) / 3); y++) {
      for (let x = Math.floor((cx * W) / 3); x < Math.floor(((cx + 1) * W) / 3); x++) {
        const o = y * W + x;
        s.d += far(a[o]!, b[o]!);
        s.n++;
        for (const j of [0, 1, 2] as const) {
          s.a[j] += a[o]![j];
          s.b[j] += b[o]![j];
        }
      }
    }
    const m = (v: Lab): Lab => [v[0] / s.n, v[1] / s.n, v[2] / s.n];
    return { place, d: s.d / s.n, ref: hexOf(m(s.a)), page: hexOf(m(s.b)) };
  });
  for (const c of [...cells].sort((x, y) => y.d - x.d).slice(0, 2)) if (c.d > 0.12) add("region", c.d, `Furthest off: the ${c.place} of the frame (on average ${c.ref} in the reference, ${c.page} on the page).`, "Look at that part of both pictures side by side (the sheet) and bring it closer first.");

  // framing and detail, from the edges
  const [ea, eb] = [edges(a, W, H), edges(b, W, H)];
  const f = findFraming(ea, eb, W, H);
  if (f.best > 0.35 && f.best - f.now > 0.12) {
    const way = [Math.abs(f.dx) >= 0.03 ? `${pct(Math.abs(f.dx))} ${f.dx > 0 ? "right" : "left"}` : "", Math.abs(f.dy) >= 0.03 ? `${pct(Math.abs(f.dy))} ${f.dy > 0 ? "down" : "up"}` : ""].filter(Boolean).join(" and ");
    const zoom = f.scale === 1 ? "" : `${f.scale > 1 ? "larger" : "smaller"} (x${f.scale})`;
    if (way || zoom) add("framing", 0.6 + f.best - f.now, `The shapes line up when what the page shows is ${[zoom, way ? `moved ${way}` : ""].filter(Boolean).join(" and ")}.`, [zoom ? `Move the camera ${f.scale > 1 ? "closer" : "back"} (its distance to the subject x${round(1 / f.scale)})` : "", way ? `${zoom ? "pan" : "Pan"} the camera the opposite way (or camera.setViewOffset)` : ""].filter(Boolean).join(", then ") + ". Do this before the colours: the places above shift with it.");
  }
  const sum = (e: Float64Array) => e.reduce((s, x) => s + x, 0) / e.length;
  const [da, db] = [sum(ea), sum(eb)];
  const detail = da < 1e-4 && db < 1e-4 ? 1 : Math.min(da, db) / Math.max(da, db, 1e-6);
  if (detail < 0.6) add("detail", (1 - detail) * 0.6, db < da ? `The page has ${pct(db / da)} of the detail (edges) of the reference: it looks empty or flat next to it.` : `The page is busier than the reference (${round(db / Math.max(da, 1e-6), 1)} times the edges).`, db < da ? "Add objects, textures or normal maps where the reference has them, and shadows and ambient occlusion for depth." : "Take small objects out, use calmer textures, or fog to quiet the distance.");

  const mean = a.reduce((s, c, i) => s + far(c, b[i]!), 0) / n;
  const flat = sum(ea) < 1e-4 && sum(eb) < 1e-4;
  const parts = {
    light: Math.round(100 * clamp01(1 - Math.abs(dL) / 0.4 - Math.abs(dR) / 1.2)),
    colour: Math.round((100 * (match(pa, pb) + match(pb, pa))) / 2),
    layout: Math.round(100 * (0.65 * clamp01(1 - mean / 0.3) + 0.35 * (flat ? 1 : clamp01(f.now)))),
    detail: Math.round(100 * detail),
  };
  return {
    score: Math.round(0.25 * parts.light + 0.3 * parts.colour + 0.3 * parts.layout + 0.15 * parts.detail),
    parts,
    reference: { palette: pa, lightness: round(A.L) },
    page: { palette: pb, lightness: round(B.L) },
    findings: findings.sort((x, y) => y.weight - x.weight),
  };
}

/** Where the two pictures differ: black is the same, bright red far apart. */
function heat(ref: Image, page: Image): Image {
  const data = new Uint8Array(ref.width * ref.height * 4);
  for (let o = 0; o < data.length; o += 4) {
    const d = far(oklab(ref.data[o]!, ref.data[o + 1]!, ref.data[o + 2]!), oklab(page.data[o]!, page.data[o + 1]!, page.data[o + 2]!));
    const v = Math.min(1, d / 0.4);
    data[o] = Math.round(255 * Math.min(1, v * 1.6));
    data[o + 1] = Math.round(220 * Math.max(0, v - 0.6) * 2.5);
    data[o + 3] = 255;
  }
  return { width: ref.width, height: ref.height, data };
}

const MAX_BYTES = 40 * 1024 * 1024;

/** The kind of picture a file is, by its first bytes; anything that is not a picture is refused. */
export function pictureType(head: Uint8Array): string | undefined {
  const s = Buffer.from(head.subarray(0, 16)).toString("latin1");
  if (s.startsWith("\x89PNG")) return "image/png";
  if (s.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (s.startsWith("GIF8")) return "image/gif";
  if (s.startsWith("RIFF") && s.slice(8, 12) === "WEBP") return "image/webp";
  if (s.startsWith("BM")) return "image/bmp";
  if (s.slice(4, 12) === "ftypavif") return "image/avif";
  return undefined;
}

function readPicture(file: string): { data: Buffer; type: string } {
  const missing = `path not found: ${file}; give the picture to compare with (.png, .jpg, .webp, .gif, .avif or .bmp)`;
  let fd: number;
  try {
    // checked and read through one handle, so it is the same file; O_NONBLOCK so that a pipe does not hang the open
    fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch {
    throw new Error(missing);
  }
  let data: Buffer;
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error(missing);
    if (st.size > MAX_BYTES) throw new Error(`${basename(file)} is ${Math.round(st.size / 1048576)} MB; a reference may be at most ${MAX_BYTES / 1048576} MB`);
    data = readFileSync(fd);
  } finally {
    closeSync(fd);
  }
  const type = pictureType(data);
  if (!type) throw new Error(`${basename(file)} is not a picture this reads (.png, .jpg, .webp, .gif, .avif, .bmp)`);
  return { data, type };
}

const WIDTH = 320;

/** Decodes pictures with the browser (it reads every format), scaled to `w` wide; the first gives the height. */
const DECODE = async ([urls, w]: [string[], number]): Promise<{ size: [number, number]; width: number; height: number; data: string }[]> => {
  type Ctx = { drawImage(i: unknown, x: number, y: number, w: number, h: number): void; getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray }; fillRect(x: number, y: number, w: number, h: number): void; imageSmoothingQuality: string };
  const g = globalThis as unknown as { Image: new () => { src: string; decode(): Promise<void>; naturalWidth: number; naturalHeight: number }; document: { createElement(t: string): { width: number; height: number; getContext(t: string, o?: object): Ctx } }; btoa(s: string): string };
  const out: { size: [number, number]; width: number; height: number; data: string }[] = [];
  let h = 0;
  for (const url of urls) {
    const img = new g.Image();
    img.src = url;
    await img.decode();
    if (!h) h = Math.max(16, Math.min(w * 4, Math.round((w * img.naturalHeight) / Math.max(1, img.naturalWidth))));
    const c = g.document.createElement("canvas");
    c.width = w;
    c.height = h;
    const x = c.getContext("2d", { willReadFrequently: true });
    x.imageSmoothingQuality = "high";
    x.fillRect(0, 0, w, h);
    x.drawImage(img, 0, 0, w, h);
    const px = x.getImageData(0, 0, w, h).data;
    let s = "";
    for (let i = 0; i < px.length; i += 8192) s += String.fromCharCode(...px.subarray(i, i + 8192));
    out.push({ size: [img.naturalWidth, img.naturalHeight], width: w, height: h, data: g.btoa(s) });
  }
  return out;
};

const dataUrl = (p: { data: Buffer; type: string }): string => `data:${p.type};base64,${p.data.toString("base64")}`;

export async function reference(opts: ReferenceOptions): Promise<ReferenceResult> {
  const file = resolve(opts.image);
  const picture = readPicture(file);
  const o = await openRunPage(opts);
  const result: ReferenceResult = { ok: false, url: o.url, image: file, ...(opts.min !== undefined ? { min: opts.min } : {}), issues: o.issues };
  try {
    if (!o.loaded) return result;
    // the pictures are decoded in a page of their own: the project's page may refuse data: images (CSP)
    const lab = await o.browser.newPage();
    const decode = async (urls: string[]) => (await lab.evaluate(DECODE, [urls, WIDTH] as [string[], number])).map((d) => ({ size: d.size, img: { width: d.width, height: d.height, data: new Uint8Array(Buffer.from(d.data, "base64")) } }));
    let size: [number, number];
    try {
      size = (await decode([dataUrl(picture)]))[0]!.size;
    } catch (e) {
      throw new Error(`${basename(file)} could not be decoded (${(e as Error).message.split("\n")[0]})`);
    }
    // the page in the proportions of the reference, unless a size was asked for
    if (opts.width === undefined && opts.height === undefined) {
      const shape = Math.max(0.3, Math.min(4, size[0] / Math.max(1, size[1])));
      const w = Math.round(Math.min(960, 640 * Math.sqrt(shape)));
      await o.page.setViewportSize({ width: w, height: Math.round(w / shape) });
      // from the start in this size: a page without a resize handler would stay in the old one
      o.issues.length = 0;
      await o.page.reload({ waitUntil: "load", timeout: 30_000 });
    }
    await settle(o.page, opts.wait ?? 1500);
    const steps = await runSteps(o, opts.steps ?? []);
    if (steps.some((s) => !s.ok)) return result;
    const shot = await o.page.screenshot({ type: "png" });
    const [r, p] = await decode([dataUrl(picture), dataUrl({ data: shot, type: "image/png" })]);
    const report = compareReference(r!.img, p!.img);
    result.report = report;
    result.sheet = encodePng(contactSheet([r!.img, p!.img, heat(r!.img, p!.img)], WIDTH));
    const dir = insideDir(o.stateDir, "the reference folder", "reference");
    assertNoLinks(o.stateDir, dir, "the reference folder");
    const name = safeName(basename(file).replace(/\.[^.]+$/, ""));
    const kept = join(dir, `${name}.json`);
    assertNoLinks(o.stateDir, kept, "the reference score");
    try {
      const last = JSON.parse(readFileSync(kept, "utf8")) as { score?: unknown };
      if (typeof last.score === "number") result.before = last.score;
    } catch {
      /* the first run */
    }
    makeStateDir(o.stateDir);
    mkdirSync(dir, { recursive: true });
    result.sheetFile = join(dir, `${name}.png`);
    assertNoLinks(o.stateDir, result.sheetFile, "the reference sheet");
    writeFileSync(result.sheetFile, result.sheet);
    if (opts.save !== false) writeFileSync(kept, `${JSON.stringify({ score: report.score, parts: report.parts })}\n`);
  } finally {
    await o.close();
  }
  result.ok = !!result.report && (opts.min === undefined || result.report.score >= opts.min) && !result.issues.some((i) => i.severity === "error");
  return result;
}

export function formatReference(r: ReferenceResult, limit = 8): string {
  const out: string[] = [];
  const rep = r.report;
  if (!rep) out.push(`Threesmith reference: not measured – ${r.url}`);
  else {
    const p = rep.parts;
    out.push(`Threesmith reference: ${rep.score}/100 like ${basename(r.image)}${r.before !== undefined ? ` (${rep.score === r.before ? "the same as" : `${signed(rep.score - r.before)} against`} the last run)` : ""}${r.min !== undefined ? ` – ${rep.score >= r.min ? "PASS" : "FAIL"}, asked for ${r.min}` : ""} – ${r.url}`);
    out.push(`light ${p.light} · colour ${p.colour} · layout ${p.layout} · detail ${p.detail}`);
    const show = (l: PaletteColor[]) => l.map((c) => `${c.hex} ${pct(c.share)} ${c.place}`).join(", ");
    out.push(`reference colours: ${show(rep.reference.palette)}`, `page colours:      ${show(rep.page.palette)}`);
    if (rep.findings.length) out.push("what brings it closer, the largest first:");
    rep.findings.slice(0, limit).forEach((f, i) => out.push(`${i + 1}. [${f.kind}] ${f.message}`, `   fix: ${f.fix}`));
    if (rep.findings.length > limit) out.push(`   +${rep.findings.length - limit} smaller`);
    if (!rep.findings.length) out.push("No clear difference left in light, colour, framing or detail: compare the shapes in the sheet by eye.");
  }
  out.push(...formatIssues(r.issues));
  if (r.sheetFile) out.push(`sheet (reference, page, distance): ${r.sheetFile}`);
  return out.join("\n");
}
