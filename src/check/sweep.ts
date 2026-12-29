import { play, type PlayOptions, type PlayResult } from "./play.js";
import type { PlayStep } from "./steps.js";
import { round } from "./util.js";

/**
 * The same play at several frame rates, on the deterministic clock: a game that moves per frame instead of per second
 * runs twice as fast on a 120 Hz screen, and nothing shows it on the machine it was written on. Each claim is judged
 * at every rate, and each watched number is compared between them: one that grows with the frame rate is named, with
 * the factor.
 */

export const SWEEP_LIMITS = { min: 5, max: 240, rates: 5 } as const;

export interface SweepValue {
  js: string;
  /** What is compared: the value at the end, or the lowest or highest value seen. */
  what: "end" | "min" | "max";
  /** The value per rate, in the order of `rates`. */
  values: (number | number[])[];
  /** The largest difference, as a share of the size of the value (1 is as big as the value itself). */
  spread: number;
  /** The change from the start grows with the frame rate: it moves per frame, not per second. */
  perFrame: boolean;
}

export interface SweepResult {
  ok: boolean;
  url: string;
  rates: number[];
  runs: PlayResult[];
  /** Watched numbers that differ between the rates by more than the tolerance. */
  differs: SweepValue[];
  /** Watched numbers that are the same at every rate, within the tolerance. */
  same: number;
  tolerance: number;
}

/** The rates to run: whole numbers, each once, the lowest first. */
export function sweepRates(list: readonly number[]): number[] {
  const rates = [...new Set(list)].sort((a, b) => a - b);
  if (rates.length < 2) throw new Error("sweep needs two or more different frame rates, such as 30, 60, 120");
  if (rates.length > SWEEP_LIMITS.rates) throw new Error(`sweep takes at most ${SWEEP_LIMITS.rates} frame rates`);
  for (const r of rates) if (!Number.isInteger(r) || r < SWEEP_LIMITS.min || r > SWEEP_LIMITS.max) throw new Error(`sweep: a frame rate is a whole number from ${SWEEP_LIMITS.min} to ${SWEEP_LIMITS.max}, got ${r}`);
  return rates;
}

/** `frames n` stands for n frames at 60 per second: at another rate it must last as long, not as many frames. */
const inTime = (steps: readonly PlayStep[]): PlayStep[] => steps.map((s) => (s.type === "frames" ? { type: "wait", ms: (s.n * 1000) / 60 } : s));

const nums = (v: unknown): number[] | undefined => (typeof v === "number" ? [v] : Array.isArray(v) && v.length > 0 && v.length <= 16 && v.every((x) => typeof x === "number") ? (v as number[]) : undefined);

/** Compares one number (or vector) between the rates. `starts` is where it began, to see growth with the rate; `scale` the largest size it had in any run. */
export function compareRates(js: string, what: SweepValue["what"], rates: readonly number[], values: readonly unknown[], starts: readonly unknown[], tolerance: number, scale = 0): SweepValue | "same" | undefined {
  const v = values.map(nums);
  if (v.some((x) => !x || x.length !== v[0]!.length)) return undefined;
  const all = v as number[][];
  const s = starts.map(nums);
  let spread = 0;
  let axis = 0;
  for (let i = 0; i < all[0]!.length; i++) {
    const col = all.map((x) => x[i]!);
    const from = s[0]?.[i] ?? 0;
    // the size of the value: how far it is from zero or from where it began, and never so small that rounding counts
    const size = Math.max(...col.map(Math.abs), ...col.map((x) => Math.abs(x - from)), scale, 0.05);
    const d = (Math.max(...col) - Math.min(...col)) / size;
    if (d > spread) [spread, axis] = [d, i];
  }
  if (spread <= tolerance) return "same";
  // moved per frame: the distance from the start is proportional to the rate, at every rate
  const moved = all.map((x, k) => x[axis]! - (s[k]?.[axis] ?? 0));
  const per = moved.map((m, k) => m / rates[k]!);
  const mean = per.reduce((a, b) => a + b, 0) / per.length;
  const perFrame = what !== "min" && Math.abs(mean) > 1e-6 && per.every((p) => Math.abs(p - mean) <= Math.abs(mean) * 0.12);
  return { js, what, values: all.map((x) => (x.length === 1 ? x[0]! : x)), spread: round(spread), perFrame };
}

export async function sweepPlay(opts: PlayOptions, list: readonly number[], tolerance = 0.05): Promise<SweepResult> {
  const rates = sweepRates(list);
  if (opts.fixedDt !== undefined) throw new Error("sweep sets the frame time itself: leave fixed_dt out");
  if (!opts.watch?.length && !opts.expect?.length) throw new Error("sweep compares watched values and claims: give watch or expect, e.g. watch $('player').position");
  const steps = inTime(opts.steps ?? []);
  const shown = rates.reduce((a, b) => (Math.abs(b - 60) < Math.abs(a - 60) ? b : a));
  const runs: PlayResult[] = [];
  for (const fps of rates) runs.push(await play({ ...opts, steps, seed: opts.seed ?? 1, fixedDt: 1000 / fps, screenshot: opts.screenshot !== false && fps === shown }));

  const differs: SweepValue[] = [];
  let same = 0;
  for (const [i, w] of (runs[0]?.watch ?? []).entries()) {
    const per = runs.map((r) => r.watch[i]);
    if (per.some((x) => !x || x.error !== undefined)) continue;
    const starts = per.map((x) => x!.series[0]?.v);
    const scale = Math.max(0, ...per.flatMap((x) => [Math.abs(x!.min ?? 0), Math.abs(x!.max ?? 0)]));
    let hit: SweepValue | undefined;
    let compared = false;
    for (const what of ["end", "max", "min"] as const) {
      const c = compareRates(w.js, what, rates, per.map((x) => (what === "end" ? x!.end : (x![what] ?? x!.end))), starts, tolerance, scale);
      if (!c) continue;
      compared = true;
      if (c !== "same") {
        hit = c;
        break; // one line per value: its end first
      }
    }
    if (hit) differs.push(hit);
    else if (compared) same++;
  }
  return { ok: runs.every((r) => r.ok) && !differs.length, url: runs[0]?.url ?? "", rates, runs, differs, same, tolerance };
}

export function formatRateSweep(r: SweepResult): string {
  const out = [`Threesmith play at ${r.rates.join(", ")} fps: ${r.ok ? "PASS" : "FAIL"} – ${r.url}`];
  const show = (v: number | number[]) => (Array.isArray(v) ? `[${v.join(", ")}]` : String(v));
  for (const d of r.differs) {
    out.push(`✖ ${d.js} depends on the frame rate: ${d.what === "end" ? "" : `${d.what} `}${d.values.map((v, i) => `${show(v)} at ${r.rates[i]}`).join(", ")}`);
    out.push(
      d.perFrame
        ? "    It moves a fixed amount per frame. fix: multiply the step by the seconds since the last frame (const dt = timer.getDelta(); x += speed * dt)."
        : "    fix: multiply every step by the frame's delta; for damping use THREE.MathUtils.damp or 1 - Math.exp(-k * dt), and step physics with a fixed timestep.",
    );
  }
  if (r.same) out.push(`✔ ${r.same} watched value${r.same === 1 ? "" : "s"} the same at every rate (within ${Math.round(r.tolerance * 100)}%)`);
  const claims = r.runs[0]?.claims ?? [];
  if (claims.length) out.push("claims:");
  claims.forEach((c, i) => {
    const per = r.runs.map((x) => x.claims[i]!);
    if (per.every((x) => x.ok)) out.push(`  ok   ${c.text}  -> at every rate`);
    else for (const [k, x] of per.entries()) if (!x.ok) out.push(`  FAIL ${c.text}  -> at ${r.rates[k]} fps ${x.message}`);
  });
  const seen = new Set<string>();
  r.runs.forEach((run, k) => {
    for (const s of run.steps.filter((x) => !x.ok)) out.push(`✖ step ${s.n} ${s.label} at ${r.rates[k]} fps: ${s.error}`);
    for (const i of run.issues.filter((x) => x.severity === "error" && x.kind !== "step-failed")) {
      if (seen.has(i.message)) continue;
      seen.add(i.message);
      out.push(`✖ [${i.kind}] at ${r.rates[k]} fps: ${i.message}`);
    }
  });
  const shot = r.runs.find((x) => x.screenshot)?.screenshot;
  if (shot) out.push(`screenshot: ${shot}`);
  return out.join("\n");
}
