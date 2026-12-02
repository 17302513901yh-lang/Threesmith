import type * as LeaksModule from "../src/check/leaks.js";
import type * as PerfModule from "../src/check/perf.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { leaks } from "../src/check/leaks.js";
import { perf } from "../src/check/perf.js";
import { buildProgram } from "../src/program.js";
import { project } from "./helpers.js";

// The browser-free half of the range checks: valid values must reach perf() and leaks() unchanged.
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

const cycle = '{"type":"wait","ms":50}';

async function run(...args: string[]): Promise<void> {
  await buildProgram().parseAsync(["node", "threesmith", ...args]);
}

describe("perf --seconds and leaks --cycles accept their whole range", () => {
  const dir = project({ "a.js": "export {};\n" });

  beforeEach(() => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(perf).mockClear();
    vi.mocked(leaks).mockClear();
    process.exitCode = undefined;
  });

  it.each([
    [["--seconds", "0.5"], 0.5],
    [["--seconds", "1.5"], 1.5],
    [["--seconds", "120"], 120],
    [[], 5],
  ])("perf %j measures %s seconds", async (extra, seconds) => {
    await run("perf", dir, "--no-save", ...extra);
    expect(perf).toHaveBeenCalledTimes(1);
    expect(vi.mocked(perf).mock.calls[0]?.[0]).toMatchObject({ seconds });
  });

  it.each([
    [["--cycles", "2"], 2],
    [["--cycles", "7"], 7],
    [["--cycles", "200"], 200],
    [[], 5],
  ])("leaks %j repeats %s cycles", async (extra, cycles) => {
    await run("leaks", dir, "--cycle", cycle, ...extra);
    expect(leaks).toHaveBeenCalledTimes(1);
    expect(vi.mocked(leaks).mock.calls[0]?.[0]).toMatchObject({ cycles });
  });
});
