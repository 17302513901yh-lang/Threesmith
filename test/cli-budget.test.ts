import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as DeviceModule from "../src/check/device.js";
import type * as LeaksModule from "../src/check/leaks.js";
import type * as PerfModule from "../src/check/perf.js";
import { device } from "../src/check/device.js";
import { leaks } from "../src/check/leaks.js";
import { perf } from "../src/check/perf.js";
import { buildProgram } from "../src/program.js";
import { project } from "./helpers.js";

// The browser-free half of the --budget checks: a valid budget must reach the command unchanged.
vi.mock("../src/check/perf.js", async (importOriginal) => ({
  ...(await importOriginal<typeof PerfModule>()),
  perf: vi.fn(async () => ({ ok: true })),
  formatPerf: vi.fn(() => "perf"),
}));
vi.mock("../src/check/leaks.js", async (importOriginal) => ({
  ...(await importOriginal<typeof LeaksModule>()),
  leaks: vi.fn(async () => ({ ok: true })),
  formatLeaks: vi.fn(() => "leaks"),
}));
vi.mock("../src/check/device.js", async (importOriginal) => ({
  ...(await importOriginal<typeof DeviceModule>()),
  device: vi.fn(async () => ({ ok: true })),
  formatDevice: vi.fn(() => "device"),
}));

const cycle = '{"type":"wait","ms":50}';

async function run(...args: string[]): Promise<void> {
  await buildProgram().parseAsync(["node", "threesmith", ...args]);
}

describe("valid --budget lists", () => {
  const dir = project({ "a.js": "export {};\n" });

  beforeEach(() => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(perf).mockClear();
    vi.mocked(leaks).mockClear();
    vi.mocked(device).mockClear();
    process.exitCode = undefined;
  });

  it.each([
    ["frameMs=20,calls=200", { frameMs: 20, calls: 200 }],
    ["frameMs=16.7, calls = 0 , triangles=500000", { frameMs: 16.7, calls: 0, triangles: 500000 }],
    ["textures=64,geometries=10,programs=3,calls=1e3", { textures: 64, geometries: 10, programs: 3, calls: 1000 }],
    ["calls=5,", { calls: 5 }],
  ])("perf --budget %s", async (list, budget) => {
    await run("perf", dir, "--no-save", "--budget", list);
    expect(vi.mocked(perf).mock.calls[0]?.[0].budget).toEqual(budget);
  });

  it("perf without --budget passes none", async () => {
    await run("perf", dir, "--no-save");
    expect(vi.mocked(perf).mock.calls[0]?.[0]).not.toHaveProperty("budget");
  });

  it.each([
    ["heapKb=200", { heapKb: 200 }],
    ["geometries=0,textures=0,programs=0,objects=2,scenes=0,undisposed=0,heapKb=64.5", { geometries: 0, textures: 0, programs: 0, objects: 2, scenes: 0, undisposed: 0, heapKb: 64.5 }],
  ])("leaks --budget %s", async (list, budget) => {
    await run("leaks", dir, "--cycle", cycle, "--budget", list);
    expect(vi.mocked(leaks).mock.calls[0]?.[0].budget).toEqual(budget);
  });

  it("leaks without --budget passes none", async () => {
    await run("leaks", dir, "--cycle", cycle);
    expect(vi.mocked(leaks).mock.calls[0]?.[0]).not.toHaveProperty("budget");
  });

  it("device --budget frameMs=16,textureMb=8", async () => {
    await run("device", dir, "--budget", "frameMs=16,textureMb=8");
    expect(vi.mocked(device).mock.calls[0]?.[0].budget).toEqual({ frameMs: 16, textureMb: 8 });
  });
});
