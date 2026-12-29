import { describe, expect, it } from "vitest";
import { findChromium } from "../src/check/browser.js";
import { feel, feelVerdicts, formatFeel, framesToWatch, judgeFeel, measureFeel, type Shot } from "../src/check/feel.js";
import { gamePage } from "./run-helpers.js";

const have = !!findChromium();
const EYE = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 5, 1];

/** A 20x10 picture of one grey, with the first `n` pixels white. */
const shot = (frame: number, n = 0, camera: number[] | null = EYE): Shot => {
  const data = new Uint8Array(20 * 10 * 4).fill(60);
  data.fill(255, 0, n * 4);
  return { frame, image: { width: 20, height: 10, data }, camera };
};
const moved = (x: number) => EYE.map((v, i) => (i === 12 ? x : v));

describe("feel, on recorded frames", () => {
  const quiet = [0, 1, 2, 3, 4, 5].map((f) => shot(f));

  it("finds the first change, the peak and when it is over", () => {
    const r = measureFeel([shot(0), shot(1), shot(2, 4), shot(3, 20), shot(4, 6), shot(5)], quiet);
    expect(r).toMatchObject({ responseMs: 33, settleMs: 83, leftOver: 0, noise: 0, shake: null, sound: null });
    expect(r.peak).toMatchObject({ ms: 50, changed: 0.1, place: "top" });
    expect(r.flash).toBeGreaterThan(10);
    expect(judgeFeel(r, ["response <= 50ms", "peak >= 5%", "settles <= 60ms", "sound", "not shake", "peak is big"]).map((c) => c.ok)).toEqual([true, true, false, false, true, false]);
  });

  it("says when nothing happens, when it is late, small or lasting", () => {
    const none = measureFeel(quiet, quiet);
    expect(none.responseMs).toBeNull();
    expect(feelVerdicts(none)[0]).toMatchObject({ severity: "error", kind: "no-response" });
    expect(judgeFeel(none, ["response <= 50ms", "settles"]).map((c) => c.value)).toEqual(["no visible response", "no"]);
    const late = measureFeel([shot(0), shot(12, 30)], [shot(0), shot(12)]);
    expect(feelVerdicts(late).map((v) => v.kind)).toContain("late");
    expect(late.settleMs).toBeNull();
    expect(late.leftOver).toBeCloseTo(0.15);
  });

  it("measures the camera against the run without the input", () => {
    const walk = [0, 1, 2, 3].map((f) => shot(f, 0, moved(f))); // the camera walks by itself in both runs
    const kick = measureFeel([shot(0, 0, moved(0)), shot(1, 9, moved(1.2)), shot(2, 0, moved(2)), shot(3, 0, moved(3))], walk);
    expect(kick.shake).toEqual({ units: 0.2, degrees: 0, back: true });
    const drift = measureFeel([shot(0, 0, moved(0)), shot(1, 9, moved(1.2)), shot(2, 0, moved(2.2)), shot(3, 0, moved(3.2))], walk);
    expect(drift.shake?.back).toBe(false);
    expect(feelVerdicts(drift).find((v) => v.kind === "shake")?.message).toContain("does not come back");
  });

  it("counts only the sounds the input adds, and only after it", () => {
    const r = measureFeel(quiet, quiet, { with: [100, 516.7, 700], without: [100, 700], at: 500 });
    expect(r.sound).toEqual({ ms: 17, count: 1 });
  });

  it("keeps a page that does not repeat apart from the reaction", () => {
    const r = measureFeel([shot(0, 10), shot(1, 10), shot(2, 10)], [shot(0), shot(1), shot(2)]);
    expect(r.noise).toBeCloseTo(0.05);
    expect(r.responseMs).toBeNull();
    expect(feelVerdicts(r)[0]?.kind).toBe("not-repeatable");
  });

  it("watches every frame first, then every third, and always the last", () => {
    const f = framesToWatch(1500);
    expect(f.slice(0, 3)).toEqual([1, 2, 3]);
    expect(f.at(-1)).toBe(90);
    expect(f.length).toBeLessThan(60);
  });
});

const GAME = `import * as THREE from 'three';
const renderer = new THREE.WebGLRenderer(); renderer.setSize(320, 240); document.body.style.margin = 0; document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene(); scene.background = new THREE.Color(0x203040);
const camera = new THREE.PerspectiveCamera(60, 4 / 3, 0.1, 100); camera.position.z = 6;
const spinner = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshNormalMaterial()); spinner.name = 'spinner'; spinner.position.x = -2; scene.add(spinner);
const flash = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial({ color: 0xffffff })); flash.name = 'flash'; flash.position.x = 2; flash.visible = false; scene.add(flash);
const keys = {}; addEventListener('keydown', (e) => { keys[e.code] = true; }); addEventListener('keyup', (e) => { keys[e.code] = false; });
let t0 = -1; const audio = new AudioContext();
renderer.setAnimationLoop((t) => {
  spinner.rotation.y = t / 300; spinner.position.y = Math.random();
  if (keys.Space && t0 < 0) { t0 = t; const s = audio.createOscillator(); s.start(); }
  const age = t0 < 0 ? 1e9 : t - t0;
  flash.visible = age < 200;
  camera.position.x = age < 100 ? 0.1 : 0;
  renderer.render(scene, camera);
});
`;

describe.skipIf(!have)("feel, in the page", () => {
  it("measures one key press in a scene where other things move", async () => {
    const r = await feel({ target: gamePage(GAME), width: 320, height: 240, wait: 300, input: { type: "press", key: "Space" }, watchMs: 500, expect: ["response <= 50ms", "peak >= 2%", "settles <= 300ms", "sound", "shake"] });
    expect(r.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(r.report?.noise).toBe(0);
    expect(r.report?.responseMs).toBe(17);
    expect(r.report?.sound).toEqual({ ms: 17, count: 1 });
    expect(r.report?.shake).toMatchObject({ units: 0.1, back: true });
    expect(r.claims.every((c) => c.ok), JSON.stringify(r.claims)).toBe(true);
    expect(r.ok).toBe(true);
    expect(formatFeel(r)).toContain("first visible change: 17 ms after the input");
    expect(r.sheet?.length).toBeGreaterThan(100);
  }, 120_000);

  it("fails on a key that does nothing", async () => {
    const r = await feel({ target: gamePage(GAME), width: 320, height: 240, wait: 100, input: { type: "press", key: "x" }, watchMs: 200 });
    expect(r.ok).toBe(false);
    expect(formatFeel(r)).toContain("Nothing on the screen changes after the input");
  }, 120_000);

  it("refuses an input that is no input", async () => {
    await expect(feel({ target: ".", input: { type: "wait", ms: 5 } })).rejects.toThrow(/must be one of click, press/);
  });
});
