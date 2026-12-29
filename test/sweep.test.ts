import { describe, expect, it } from "vitest";
import { findChromium } from "../src/check/browser.js";
import { compareRates, formatRateSweep, sweepPlay, sweepRates } from "../src/check/sweep.js";
import { gamePage } from "./run-helpers.js";

const have = !!findChromium();

const SCENE = (body: string) => `import * as THREE from 'three';
const renderer = new THREE.WebGLRenderer(); renderer.setSize(160, 120); document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene(); const camera = new THREE.PerspectiveCamera(60, 4 / 3, 0.1, 100); camera.position.z = 8;
const car = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshNormalMaterial()); car.name = 'car'; scene.add(car);
let last = performance.now();
renderer.setAnimationLoop(() => { const now = performance.now(); const dt = (now - last) / 1000; last = now; ${body} renderer.render(scene, camera); });
`;

describe("sweep", () => {
  it("takes two to five different whole rates", () => {
    expect(sweepRates([120, 30, 60, 30])).toEqual([30, 60, 120]);
    expect(() => sweepRates([60])).toThrow(/two or more/);
    expect(() => sweepRates([60, 60])).toThrow(/two or more/);
    expect(() => sweepRates([0, 60])).toThrow(/whole number from 5 to 240/);
    expect(() => sweepRates([30.5, 60])).toThrow(/whole number/);
    expect(() => sweepRates([10, 20, 30, 40, 50, 60])).toThrow(/at most 5/);
  });

  it("tells movement per frame from movement per second", () => {
    const rates = [30, 60, 120];
    expect(compareRates("x", "end", rates, [3, 6, 12], [0, 0, 0], 0.05)).toMatchObject({ perFrame: true, spread: 0.75 });
    expect(compareRates("x", "end", rates, [6, 6.02, 6.1], [0, 0, 0], 0.05)).toBe("same");
    // differs, but not in proportion to the rate (damping per frame)
    expect(compareRates("x", "end", rates, [2, 3, 3.5], [0, 0, 0], 0.05)).toMatchObject({ perFrame: false });
    // far from zero: what it moved counts, not where it stands
    expect(compareRates("p", "end", rates, [[100, 1, 0], [100, 2, 0], [100, 4, 0]], [[100, 0, 0], [100, 0, 0], [100, 0, 0]], 0.05)).toMatchObject({ perFrame: true });
    expect(compareRates("s", "end", rates, ["a", "a", "b"], ["a", "a", "a"], 0.05)).toBeUndefined();
  });

  it("needs something to compare and sets the frame time itself", async () => {
    await expect(sweepPlay({ target: "." }, [30, 60])).rejects.toThrow(/give watch or expect/);
    await expect(sweepPlay({ target: ".", watch: ["1"], fixedDt: 16 }, [30, 60])).rejects.toThrow(/leave fixed_dt out/);
  });

  it.skipIf(!have)("names a value that moves per frame, and passes one that uses the delta", async () => {
    const bad = await sweepPlay({ target: gamePage(SCENE("car.position.x += 0.05;")), wait: 0, steps: [{ type: "frames", n: 60 }], watch: ["$('car').position.x"], expect: ["$('car').position.x < 4"], screenshot: false }, [30, 60, 120]);
    expect(bad.ok).toBe(false);
    expect(bad.differs).toHaveLength(1);
    expect(bad.differs[0]).toMatchObject({ perFrame: true, what: "end" });
    const text = formatRateSweep(bad);
    expect(text).toContain("$('car').position.x depends on the frame rate");
    expect(text).toContain("multiply the step by the seconds");
    expect(text).toMatch(/FAIL \$\('car'\)\.position\.x < 4 {2}-> at 120 fps/);

    const good = await sweepPlay({ target: gamePage(SCENE("car.position.x += 3 * dt;")), wait: 0, steps: [{ type: "frames", n: 60 }], watch: ["$('car').position.x"], expect: ["$('car').position.x > 2.8"], screenshot: false }, [30, 60, 120]);
    expect(good.differs).toEqual([]);
    expect(good.ok).toBe(true);
    expect(formatRateSweep(good)).toContain("ok   $('car').position.x > 2.8  -> at every rate");
  }, 120_000);
});
