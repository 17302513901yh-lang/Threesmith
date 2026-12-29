import { existsSync, readFileSync, statSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { levenshtein } from "../api/lookup.js";
import { loadSkills, type Skill } from "../mcp/prompts.js";
import { enabledTools } from "../mcp/toolsets.js";
import { CLIENTS, tomlOf, type Client, type Launch } from "./clients.js";
import { ConfigEditError, jsonEntry, sameData, setJsonEntry, setTomlEntry, tomlEntry, tomlTable } from "./edit.js";

/**
 * `threesmith setup`: puts the Threesmith MCP server in the config of every coding agent that works on this project
 * (one entry added, the rest of each file kept as it is), and on request the skills and an AGENTS.md note. Pure
 * except for reading: it returns the files, and the caller writes them through the journal, so `threesmith undo`
 * takes the whole setup back. Nothing outside the project is ever written.
 */

export const SERVER_NAME = "threesmith";

export interface SetupOptions {
  /** The folder the agents are started in. */
  path: string;
  /** Client ids or names, or "all"; without it the agents found in the project and on the PATH. */
  clients?: readonly string[];
  /** Also copy the skills to where these agents read them. */
  skills?: boolean;
  /** Also add a short section to AGENTS.md. */
  agentsMd?: boolean;
  tier?: "cheap" | "premium";
  tools?: string;
  lean?: boolean;
  readOnly?: boolean;
  /** PATH to look for agents on (tests). */
  env?: { PATH?: string | undefined; PATHEXT?: string | undefined };
}

export type SetupStatus = "add" | "update" | "ok" | "by-hand" | "refused";

export interface SetupItem {
  client: string;
  name: string;
  status: SetupStatus;
  /** The config file in the project, or where the global one is. */
  file: string;
  /** Why it is refused. */
  why?: string;
  /** What to paste, for by-hand and refused. */
  snippet?: string;
  note?: string;
  /** How it was found: a file in the project, or the command. */
  found?: string;
}

export interface SetupPlan {
  root: string;
  launch: Launch;
  items: SetupItem[];
  /** Files to write, relative to the root. */
  files: { file: string; data: string }[];
  /** Skill folders that change. */
  skills: string[];
  agentsMd?: "add" | "update" | "ok";
}

export function launchOf(o: Pick<SetupOptions, "tier" | "tools" | "lean" | "readOnly">): Launch {
  if (o.tools) enabledTools(o.tools); // throws on a name that is no tool or set
  return {
    command: "npx",
    args: ["-y", "threesmith", "mcp", ...(o.tier && o.tier !== "cheap" ? ["--tier", o.tier] : []), ...(o.tools ? ["--tools", o.tools] : []), ...(o.lean ? ["--lean"] : []), ...(o.readOnly ? ["--read-only"] : [])],
  };
}

/** The client with this id, name or alias; throws naming the closest one. */
export function findClient(name: string): Client {
  const n = name.trim().toLowerCase();
  const hit = CLIENTS.find((c) => c.id === n || c.name.toLowerCase() === n || c.aliases?.includes(n));
  if (hit) return hit;
  const near = CLIENTS.map((c) => ({ id: c.id, d: Math.min(...[c.id, ...(c.aliases ?? [])].map((x) => levenshtein(n, x, 3))) })).sort((a, b) => a.d - b.d)[0]!;
  throw new Error(`unknown agent "${name}"${near.d <= 2 ? ` (did you mean ${near.id}?)` : ""}; use ${CLIENTS.map((c) => c.id).join(", ")} or all`);
}

function onPath(bin: string, env: NonNullable<SetupOptions["env"]>): boolean {
  const ext = process.platform === "win32" ? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
  return (env.PATH ?? "").split(delimiter).some((d) => d && ext.some((e) => existsSync(join(d, bin + e))));
}

/** The agents that are used in this project (a file or folder of theirs is there) or installed on this machine. */
export function detectClients(root: string, env: NonNullable<SetupOptions["env"]> = process.env): { client: Client; found: string }[] {
  const out: { client: Client; found: string }[] = [];
  for (const client of CLIENTS) {
    const mark = client.marks.find((m) => existsSync(join(root, m)));
    const bin = mark ? undefined : client.bin?.find((b) => onPath(b, env));
    if (mark) out.push({ client, found: mark });
    else if (bin) out.push({ client, found: `${bin} is installed` });
  }
  return out;
}

/** What to paste into a config by hand. */
export function snippetOf(c: Client, l: Launch): string {
  if (c.format === "toml") return tomlTable(c.section, SERVER_NAME, tomlOf(c, l)).trimEnd();
  if (c.format === "json") return JSON.stringify({ [c.section]: { [SERVER_NAME]: c.entry(l) } }, null, 2);
  const lines = Object.entries(c.entry(l)).map(([k, v]) => `    ${k}: ${JSON.stringify(v)}`);
  return [`${c.section}:`, `  ${SERVER_NAME}:`, ...lines].join("\n");
}

const START = "<!-- threesmith:start -->";
const END = "<!-- threesmith:end -->";

/** The AGENTS.md section: what an agent must know even when its client does not show server instructions. */
export const AGENTS_NOTE = `${START}
## three.js: check with Threesmith

This project has the \`threesmith\` MCP server (CLI: \`npx threesmith --help\`). It reads the three.js release that is
installed here; what you remember of three.js may be from another one.

- Not sure of a class, member or import path: \`three_api\` before you write it.
- After every edit of three.js code: \`three_review\` with \`only_new: true\`. Fix the errors first.
- Before you say it works: \`three_check\` on the page, and \`three_look\` or \`three_layout\` for what it shows.
- Something is broken and you do not know where to start: \`three_doctor\`.
${END}`;

/** AGENTS.md with the section added at the end, or put in place of an older one. */
export function withAgentsNote(text: string): string {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const note = AGENTS_NOTE.replace(/\n/g, eol);
  const a = text.indexOf(START);
  const b = a < 0 ? -1 : text.indexOf(END, a);
  if (a >= 0 && b < 0) throw new ConfigEditError(`AGENTS.md has ${START} without ${END}`);
  if (a >= 0) return text.slice(0, a) + note + text.slice(b + END.length);
  const gap = !text.trim() ? "" : text.endsWith(eol + eol) ? "" : text.endsWith("\n") ? eol : eol + eol;
  return `${text.trim() ? text : ""}${gap}${note}${eol}`;
}

/** A bundled skill as a SKILL.md for a folder shared with other skills: named threesmith-<name>, so it clashes with none. */
export function skillFile(s: Skill, forClaude: boolean): { dir: string; data: string } {
  const dir = s.name === SERVER_NAME ? s.name : `${SERVER_NAME}-${s.name}`;
  const body = forClaude ? s.body : s.body.replace(/\$ARGUMENTS/g, "what the user asked for");
  return { dir, data: `---\nname: ${dir}\ndescription: ${s.description}\n---\n\n${body}\n` };
}

const read = (file: string): string | undefined => {
  try {
    return readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
};

export function planSetup(o: SetupOptions): SetupPlan {
  const root = resolve(o.path);
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`path not found: ${o.path} is not a folder`);
  const launch = launchOf(o);
  const asked = o.clients?.map((c) => c.trim()).filter(Boolean);
  const chosen: { client: Client; found?: string }[] = !asked?.length
    ? detectClients(root, o.env ?? process.env)
    : asked.some((c) => c.toLowerCase() === "all")
      ? CLIENTS.filter((c) => c.files).map((client) => ({ client }))
      : [...new Set(asked.map(findClient))].map((client) => ({ client }));

  const plan: SetupPlan = { root, launch, items: [], files: [], skills: [] };
  for (const { client: c, found } of chosen) {
    const base = { client: c.id, name: c.name, ...(c.note ? { note: c.note } : {}), ...(found ? { found } : {}) };
    if (!c.files) {
      plan.items.push({ ...base, status: "by-hand", file: c.global ?? "", snippet: snippetOf(c, launch) });
      continue;
    }
    const file = c.files.find((f) => existsSync(join(root, f))) ?? c.files[0]!;
    try {
      const before = read(join(root, file)) ?? "";
      let had: unknown;
      let same: boolean;
      let data: string;
      if (c.format === "toml") {
        had = tomlEntry(before, c.section, SERVER_NAME);
        same = had === tomlTable(c.section, SERVER_NAME, tomlOf(c, launch)).trim();
        data = same ? before : setTomlEntry(before, c.section, SERVER_NAME, tomlOf(c, launch));
      } else {
        had = jsonEntry(before, c.section, SERVER_NAME);
        same = had !== undefined && sameData(had, c.entry(launch));
        data = same ? before : setJsonEntry(before, c.section, SERVER_NAME, c.entry(launch));
      }
      plan.items.push({ ...base, status: same ? "ok" : had === undefined ? "add" : "update", file });
      if (!same) plan.files.push({ file, data });
    } catch (e) {
      if (!(e instanceof ConfigEditError)) throw e;
      plan.items.push({ ...base, status: "refused", file, why: e.message, snippet: snippetOf(c, launch) });
    }
  }

  if (o.skills) {
    const folders = new Set(chosen.map((c) => c.client.skills).filter((s): s is string => !!s));
    for (const folder of folders) {
      let changed = false;
      for (const s of loadSkills()) {
        const f = skillFile(s, folder.startsWith(".claude/"));
        const file = `${folder}/${f.dir}/SKILL.md`;
        if (read(join(root, file)) === f.data) continue;
        plan.files.push({ file, data: f.data });
        changed = true;
      }
      if (changed) plan.skills.push(folder);
    }
  }
  if (o.agentsMd) {
    const before = read(join(root, "AGENTS.md"));
    const after = withAgentsNote(before ?? "");
    plan.agentsMd = after === before ? "ok" : before?.includes(START) ? "update" : "add";
    if (after !== before) plan.files.push({ file: "AGENTS.md", data: after });
  }
  return plan;
}

const indent = (s: string): string => s.split("\n").map((l) => `      ${l}`).join("\n");

/** `written`: the journal id of the write, or undefined for a dry run. */
export function formatSetup(p: SetupPlan, written?: number): string {
  const done = written !== undefined;
  const out = [`Threesmith setup in ${p.root}${done ? "" : " (dry run)"}`, `server: ${p.launch.command} ${p.launch.args.join(" ")}`];
  if (!p.items.length) {
    out.push("No coding agent found in this project or on the PATH.", `Name one or more: threesmith setup --client claude,codex --write. Known: ${CLIENTS.map((c) => c.id).join(", ")}, or all.`);
  }
  const verb: Record<SetupStatus, string> = { add: done ? "added" : "add", update: done ? "updated" : "update", ok: "already set up", "by-hand": "by hand", refused: "NOT CHANGED" };
  for (const i of p.items) {
    const why = i.why ? `: ${i.why}` : i.status === "by-hand" ? " (it has no config per project)" : "";
    out.push(`  ${i.status === "refused" ? "✖" : i.status === "by-hand" ? "▲" : "✔"} ${i.name}: ${verb[i.status]} ${i.file}${why}${i.found ? ` [found: ${i.found}]` : ""}`);
    if (i.snippet) out.push("    add this to it:", indent(i.snippet));
    if (i.note && i.status !== "ok") out.push(`    ${i.note}`);
  }
  for (const s of p.skills) out.push(`  ✔ skills: ${done ? "written to" : "write to"} ${s}/threesmith*/`);
  if (p.agentsMd) out.push(`  ✔ AGENTS.md: ${p.agentsMd === "ok" ? "already has the Threesmith section" : `${done ? "wrote" : p.agentsMd} the Threesmith section`}`);
  if (done && written) out.push("", `Start a new session of your agent in this folder; it should list the threesmith server. Undo with \`threesmith undo\` (journal #${written}).`);
  else if (p.files.length && !done) out.push("", `${p.files.length} file(s) to write: run again with --write.`);
  return out.join("\n");
}

/** Every agent setup knows, one line each. */
export function formatClients(): string {
  return ["id              agent                 config", ...CLIENTS.map((c) => `${c.id.padEnd(15)} ${c.name.padEnd(21)} ${c.files?.[0] ?? `${c.global} (by hand)`}`)].join("\n");
}
