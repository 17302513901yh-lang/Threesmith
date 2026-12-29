import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findChromium } from "../src/check/browser.js";
import { decodePng, encodePng, type Image } from "../src/check/png.js";
import { compareReference, formatReference, oklab, palette, pictureType, reference } from "../src/check/reference.js";
import { project } from "./helpers.js";
import { gamePage } from "./run-helpers.js";

const have = !!findChromium();

type Rgb = [number, number, number];
/** A sky over a ground, with a box in it. */
function scene(o: { sky?: Rgb; ground?: Rgb; box?: Rgb; x?: number; y?: number; size?: number; gain?: number } = {}): Image {
  const { sky = [120, 170, 220], ground = [70, 110, 60], box = [200, 60, 40], x = 70, y = 60, size = 24, gain = 1 } = o;
  const [w, h] = [160, 120];
  const data = new Uint8Array(w * h * 4);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const c = i >= x && i < x + size && j >= y && j < y + size ? box : j < 70 ? sky : ground;
      data.set([...c.map((v) => Math.min(255, Math.round(v * gain))), 255], (j * w + i) * 4);
    }
  }
  return { width: w, height: h, data };
}
const kinds = (r: ReturnType<typeof compareReference>) => r.findings.map((f) => f.kind);

describe("reference, on pictures", () => {
  it("gives 100 and no findings for the same picture", () => {
    const r = compareReference(scene(), scene());
    expect(r.score).toBe(100);
    expect(r.findings).toEqual([]);
  });

  it("reads the main colours with their share and place, the same every time", () => {
    const lab = Array.from({ length: 64 * 48 }, (_, i) => (Math.floor(i / 64) < 12 ? oklab(255, 0, 0) : oklab(0, 0, 255)));
    const p = palette(lab, 64);
    expect(p.map((c) => [c.hex, c.share, c.place])).toEqual([["#0000ff", 0.75, "most of the frame"], ["#ff0000", 0.25, "top"]]);
    expect(palette(lab, 64)).toEqual(p);
  });

  it("says how much light is missing", () => {
    const r = compareReference(scene(), scene({ gain: 0.5 }));
    const f = r.findings.find((x) => x.kind === "light")!;
    expect(f.message).toContain("darker");
    expect(f.fix).toMatch(/Raise the light about x[45]/); // half of an sRGB value is about a fifth of the light
    expect(r.score).toBeLessThan(80);
    expect(compareReference(scene({ gain: 0.5 }), scene()).findings.find((x) => x.kind === "light")!.message).toContain("lighter");
  });

  it("names the colour that is missing, where it belongs, and the one that is too much", () => {
    const r = compareReference(scene(), scene({ sky: [225, 160, 70] }));
    expect(r.findings.find((f) => f.kind === "missing-colour")!.message).toMatch(/#78aadc covers \d+% of the reference \(top\)/);
    expect(r.findings.find((f) => f.kind === "extra-colour")!.message).toContain("#e1a046");
    expect(kinds(r)).toContain("warmth");
    expect(r.findings.find((f) => f.kind === "warmth")!.message).toContain("warmer");
  });

  it("says how to move the camera when the subject is elsewhere or smaller", () => {
    const flat = { sky: [90, 90, 90] as Rgb, ground: [90, 90, 90] as Rgb };
    const moved = compareReference(scene({ ...flat, x: 96, y: 48 }), scene({ ...flat, x: 64, y: 48 }));
    expect(moved.findings[0]).toMatchObject({ kind: "framing" });
    expect(moved.findings[0]!.message).toMatch(/moved (19|20|21)% right/);
    const small = compareReference(scene({ ...flat, x: 60, y: 40, size: 40 }), scene({ ...flat, x: 68, y: 48, size: 24 }));
    expect(small.findings[0]!.message).toMatch(/larger \(x1\.(43|67)\)/);
    expect(small.findings[0]!.fix).toContain("closer");
    expect(kinds(compareReference(scene(), scene({ gain: 0.8 })))).not.toContain("framing");
  });

  it("does not trip over a single colour or another size", () => {
    const one = (v: number, w = 40, h = 30): Image => ({ width: w, height: h, data: new Uint8Array(w * h * 4).fill(v) });
    expect(compareReference(one(255), one(255, 90, 20)).score).toBe(100);
    const black = compareReference(one(255), one(0));
    expect(black.score).toBeLessThan(30);
    expect(black.findings.map((f) => f.message).join(" ")).not.toMatch(/NaN|Infinity|undefined/);
  });

  it("knows a picture by its first bytes", () => {
    expect(pictureType(encodePng(scene()))).toBe("image/png");
    expect(pictureType(Buffer.from("SECRET=1"))).toBeUndefined();
  });
});

const PAGE = (light: number, x: number) => `import * as THREE from 'three';
const renderer = new THREE.WebGLRenderer(); renderer.setSize(innerWidth, innerHeight); document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene(); scene.background = new THREE.Color(0x87b5d9);
const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.1, 100); camera.position.z = 5;
scene.add(new THREE.AmbientLight(0xffffff, ${light}));
const box = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshStandardMaterial({ color: 0xc04020 })); box.position.x = ${x}; scene.add(box);
renderer.setAnimationLoop(() => renderer.render(scene, camera));
`;

describe("reference, in the page", () => {
  it("refuses a file that is not a picture, before a browser starts", async () => {
    const dir = project({ ".env": "SECRET=1", "index.html": "" });
    await expect(reference({ target: dir, image: join(dir, ".env") })).rejects.toThrow(/\.env is not a picture/);
    await expect(reference({ target: dir, image: join(dir, "no.png") })).rejects.toThrow(/path not found/);
    mkdirSync(join(dir, "folder.png"));
    await expect(reference({ target: dir, image: join(dir, "folder.png") })).rejects.toThrow(/path not found/);
  });

  it.skipIf(!have)("opens the page in the proportions of the reference, scores it and remembers the score", async () => {
    // a wide reference: a sky with a box to the right of the middle
    const [w, h] = [480, 200];
    const data = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set([...(x > 270 && x < 350 && y > 60 && y < 140 ? [230, 80, 40] : [135, 181, 217]), 255], (y * w + x) * 4);
    const dir = gamePage(PAGE(0.3, 0));
    const image = join(dir, "look.png");
    writeFileSync(image, encodePng({ width: w, height: h, data }));
    const first = await reference({ target: dir, image, wait: 300 });
    expect(first.issues).toEqual([]);
    expect(first.before).toBeUndefined();
    const sheet = decodePng(first.sheet!);
    expect(sheet.width).toBe(3 * 320 + 2 * 2);
    expect(sheet.height).toBe(Math.round((320 * h) / w));

    writeFileSync(join(dir, "main.js"), PAGE(3, 1.2));
    const second = await reference({ target: dir, image, wait: 300, min: 60 });
    expect(second.before).toBe(first.report!.score);
    expect(second.report!.score).toBeGreaterThan(first.report!.score);
    expect(second.ok).toBe(true);
    expect(formatReference(second)).toMatch(/\d+\/100 like look\.png \(\+\d+ against the last run\) – PASS, asked for 60/);
    expect((await reference({ target: dir, image, wait: 100, min: 100, save: false })).ok).toBe(false);
  }, 120_000);
});
