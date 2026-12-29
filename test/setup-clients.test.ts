import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { undoJournal, writeFiles } from "../src/project/journal.js";
import { CLIENTS } from "../src/setup/clients.js";
import { jsonEntry, parseJsonc, setJsonEntry, setTomlEntry, tomlEntry } from "../src/setup/edit.js";
import { detectClients, findClient, formatClients, formatSetup, launchOf, planSetup, withAgentsNote } from "../src/setup/setup.js";
import { project } from "./helpers.js";

const none = { PATH: "" };
const read = (dir: string, f: string) => readFileSync(join(dir, f), "utf8");

describe("setup, config edits", () => {
  it("puts one entry in a JSONC file and keeps comments, order, indentation and line ends", () => {
    const before = '// mine\n{\n    "theme": "One", // keep "this" { too\n    "servers": {\n        "other": { "command": "x" }, /* c */\n    },\n    "url": "http://a//b",\n}\n';
    const after = setJsonEntry(before, "servers", "t", { command: "npx" });
    for (const line of before.split("\n")) expect(after).toContain(line);
    expect(jsonEntry(after, "servers", "t")).toEqual({ command: "npx" });
    expect(parseJsonc(after)).toEqual({ theme: "One", servers: { t: { command: "npx" }, other: { command: "x" } }, url: "http://a//b" });
    const crlf = setJsonEntry('{\r\n  "a": 1\r\n}\r\n', "servers", "t", { x: [1] });
    expect(crlf.replace(/\r\n/g, "")).not.toContain("\n");
  });

  it("replaces an entry of its own, and only that", () => {
    const before = '{"mcp":{"t":{"command":"old","n":[1,{"a":"}"}]},"z":{"k":true}}}';
    expect(parseJsonc(setJsonEntry(before, "mcp", "t", { command: "new" }))).toEqual({ mcp: { t: { command: "new" }, z: { k: true } } });
  });

  it("works on an empty file, an empty object and a compact one", () => {
    for (const t of ["", "\n", "{}", "{ }", '{"a":1}', '{"s":{}}', "// only a comment\n", '{ // why\n  "a": 1 }']) {
      const r = setJsonEntry(t, "s", "t", { c: 1 });
      expect(jsonEntry(r, "s", "t"), t).toEqual({ c: 1 });
    }
    expect(setJsonEntry("{}", "s", "t", 1)).toBe('{\n  "s": {\n    "t": 1\n  }\n}');
  });

  it("keeps a key with a dot as one key, and __proto__ as data", () => {
    expect(parseJsonc(setJsonEntry("{}", "amp.mcpServers", "t", {}))).toEqual({ "amp.mcpServers": { t: {} } });
    expect(Object.keys(parseJsonc('{"__proto__": {"x": 1}}') as object)).toEqual(["__proto__"]);
  });

  it("refuses a file it cannot read instead of damaging it", () => {
    for (const bad of ["{", '{"a" 1}', "[1]", '{"s": 3}', '{"a": tru}', "{} x", '{"a": "b}', "/* open"]) expect(() => setJsonEntry(bad, "s", "t", 1), bad).toThrow();
    expect(() => parseJsonc("[".repeat(5000))).toThrow(/too deep/);
  });

  it("adds a TOML table at the end, replaces it in the middle, and leaves the rest", () => {
    const base = 'model = "x"\n\n[mcp_servers.other]\ncommand = "y"\n';
    const added = setTomlEntry(base, "mcp_servers", "t", { command: "npx", args: ["-y", 'a"b'], n: 60 });
    expect(added).toBe(`${base}\n[mcp_servers.t]\ncommand = "npx"\nargs = ["-y", "a\\"b"]\nn = 60\n`);
    const mid = '[mcp_servers."t"] # old\ncommand = "old"\n\n[mcp_servers.t.env]\nA = "1"\n\n[tail]\nz = 1\n';
    const replaced = setTomlEntry(mid, "mcp_servers", "t", { command: "npx" });
    expect(replaced).toBe('[mcp_servers.t]\ncommand = "npx"\n\n[mcp_servers.t.env]\nA = "1"\n\n[tail]\nz = 1\n');
    expect(tomlEntry(replaced, "mcp_servers", "t")).toBe('[mcp_servers.t]\ncommand = "npx"');
    expect(() => setTomlEntry('mcp_servers = { a = 1 }\n', "mcp_servers", "t", {})).toThrow(/inline/);
    expect(() => setTomlEntry('[mcp_servers.t]\nargs = [\n  "a",\n]\n', "mcp_servers", "t", {})).toThrow(/several lines/);
  });
});

describe("setup", () => {
  it("knows every client once, each with a config file or where the global one is", () => {
    const names = CLIENTS.flatMap((c) => [c.id, ...(c.aliases ?? [])]);
    expect(new Set(names).size).toBe(names.length);
    for (const c of CLIENTS) {
      expect(!!c.files !== !!c.global, c.id).toBe(true);
      for (const f of c.files ?? []) expect(f).not.toMatch(/^\/|\.\./);
      expect(formatClients()).toContain(c.id);
    }
    expect(findClient("Claude Code").id).toBe("claude");
    expect(() => findClient("cursr")).toThrow(/did you mean cursor/);
  });

  it("writes a config for every agent that has one in the project; a second run changes nothing", () => {
    const dir = project({});
    const plan = planSetup({ path: dir, clients: ["all"] });
    expect(plan.items.every((i) => i.status === "add")).toBe(true);
    writeFiles(dir, "setup", "test", plan.files);
    for (const c of CLIENTS.filter((x) => x.files)) {
      const text = read(dir, c.files![0]!);
      if (c.format === "toml") expect(text).toContain('args = ["-y", "threesmith", "mcp"]');
      else expect(JSON.stringify(jsonEntry(text, c.section, "threesmith")), c.id).toContain('"threesmith","mcp"');
    }
    const again = planSetup({ path: dir, clients: ["all"] });
    expect(again.files).toEqual([]);
    expect(again.items.every((i) => i.status === "ok")).toBe(true);
    undoJournal(dir);
    expect(existsSync(join(dir, ".mcp.json"))).toBe(false);
  });

  it("finds the agents a project uses, and says what to paste for one without a project config", () => {
    const dir = project({ ".cursor/rules/a.mdc": "", ".windsurfrules": "" });
    expect(detectClients(dir, none).map((d) => d.client.id)).toEqual(["cursor", "windsurf"]);
    const plan = planSetup({ path: dir, env: none });
    expect(plan.files.map((f) => f.file)).toEqual([".cursor/mcp.json"]);
    const text = formatSetup(plan);
    expect(text).toContain("Windsurf: by hand ~/.codeium/windsurf/mcp_config.json");
    expect(text).toContain("run again with --write");
    expect(formatSetup(planSetup({ path: project({}), env: none }))).toContain("No coding agent found");
  });

  it("uses the config file that is there, updates an older entry and passes the server options on", () => {
    const dir = project({ ".opencode/opencode.jsonc": '{\n  // mine\n  "mcp": { "threesmith": { "type": "local", "command": ["old"] } }\n}\n' });
    const plan = planSetup({ path: dir, clients: ["opencode"], lean: true, tier: "premium", tools: "core,run", readOnly: true });
    expect(plan.items[0]).toMatchObject({ status: "update", file: ".opencode/opencode.jsonc" });
    expect(plan.files[0]!.data).toContain("// mine");
    expect(jsonEntry(plan.files[0]!.data, "mcp", "threesmith")).toMatchObject({ command: ["npx", "-y", "threesmith", "mcp", "--tier", "premium", "--tools", "core,run", "--lean", "--read-only"] });
    expect(() => launchOf({ tools: "nope" })).toThrow(/unknown tool set/);
  });

  it("leaves a broken config alone and shows what to add", () => {
    const dir = project({ ".mcp.json": "{ broken" });
    const plan = planSetup({ path: dir, clients: ["claude"] });
    expect(plan.files).toEqual([]);
    expect(formatSetup(plan)).toMatch(/NOT CHANGED \.mcp\.json: [\s\S]*"mcpServers"/);
  });

  it("copies the skills under names of their own, once per folder, and marks the AGENTS.md section", () => {
    const dir = project({ "AGENTS.md": "# Mine\n" });
    const plan = planSetup({ path: dir, clients: ["codex", "cursor", "claude"], skills: true, agentsMd: true });
    expect(plan.skills.sort()).toEqual([".agents/skills", ".claude/skills"]);
    const debug = plan.files.find((f) => f.file === ".agents/skills/threesmith-debug/SKILL.md")!;
    expect(debug.data).toMatch(/^---\nname: threesmith-debug\ndescription: .+\n---\n/);
    expect(debug.data).not.toContain("$ARGUMENTS");
    const agents = plan.files.find((f) => f.file === "AGENTS.md")!.data;
    expect(agents.startsWith("# Mine\n\n<!-- threesmith:start -->")).toBe(true);
    expect(withAgentsNote(agents)).toBe(agents);
    expect(withAgentsNote(agents.replace("only_new", "old") + "after\n")).toBe(agents + "after\n");
  });

  it("never writes through a link that leaves the project", async () => {
    const { symlinkSync } = await import("node:fs");
    const out = project({});
    const dir = project({});
    mkdirSync(join(out, "c"));
    writeFileSync(join(out, "c", "mcp.json"), "{}");
    symlinkSync(join(out, "c"), join(dir, ".cursor"));
    const plan = planSetup({ path: dir, clients: ["cursor"] });
    expect(() => writeFiles(dir, "setup", "t", plan.files)).toThrow(/outside the project/);
    expect(read(out, "c/mcp.json")).toBe("{}");
  });
});
