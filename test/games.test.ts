import { describe, expect, it } from "vitest";
import { findChromium } from "../src/check/browser.js";
import { feel } from "../src/check/feel.js";
import { reference } from "../src/check/reference.js";
import { sweepPlay } from "../src/check/sweep.js";

// docs/games.md and docs/cli.md show these two examples: keep what they say true.
const page = (name: string) => ({ target: `examples/${name}`, root: "." });

describe.skipIf(!findChromium())("the game examples of docs/games.md", () => {
  it("game-mistakes answers late and silently, the fixed one at once with a sound", async () => {
    const expected = ["response <= 100ms", "sound"];
    const [bad, good] = await Promise.all(["game-mistakes", "game-mistakes-fixed"].map((n) => feel({ ...page(n), input: { type: "press", key: "Space" }, expect: expected })));
    expect(bad!.claims?.map((c) => c.ok)).toEqual([false, false]);
    expect(bad!.verdicts.map((v) => v.kind)).toEqual(["late", "small", "silent"]);
    expect(good!.claims?.map((c) => c.ok)).toEqual([true, true]);
    expect(good!.verdicts).toEqual([]);
  }, 120_000);

  it("game-mistakes runs at the speed of the screen, the fixed one does not", async () => {
    const steps = [{ type: "hold" as const, key: "KeyD", ms: 1000 }];
    const [bad, good] = await Promise.all(["game-mistakes", "game-mistakes-fixed"].map((n) => sweepPlay({ ...page(n), steps, watch: ["$('Runner').position.x"] }, [30, 60, 120])));
    expect(bad!.ok).toBe(false);
    expect(bad!.differs[0]).toMatchObject({ perFrame: true });
    expect(good!.ok).toBe(true);
  }, 120_000);

  it("game-mistakes is far from its picture, the fixed one is it", async () => {
    const image = "examples/game-mistakes/reference.jpg";
    const [bad, good] = await Promise.all(["game-mistakes", "game-mistakes-fixed"].map((n) => reference({ ...page(n), image, save: false })));
    expect(bad!.report!.score).toBeLessThan(50);
    expect(bad!.report!.findings[0]!.kind).toBe("framing");
    expect(good!.report!.score).toBeGreaterThan(90);
  }, 120_000);
});
