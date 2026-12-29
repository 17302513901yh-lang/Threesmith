import type { TomlTable } from "./edit.js";

/**
 * The coding agents `threesmith setup` knows: where each reads MCP servers for one project, the shape it wants, how to
 * tell that it is used here, and where it reads skills. An agent that only has a config for the whole computer has no
 * `file`: setup prints what to paste and never writes outside the project.
 *
 * Paths and shapes are from each agent's own documentation (checked December 2026).
 */

export interface Launch {
  command: string;
  args: string[];
}

export interface Client {
  id: string;
  name: string;
  /** Other names people use for it. */
  aliases?: string[];
  /** Config file in the project; the first is used unless another one of them is already there. */
  files?: string[];
  /** The config for the whole computer, for an agent without one per project. */
  global?: string;
  format: "json" | "toml" | "yaml";
  /** The key that holds the servers. */
  section: string;
  entry(l: Launch): Record<string, unknown>;
  /** Folders and files in a project that say this agent is used there. */
  marks: string[];
  /** The command on the PATH. */
  bin?: string[];
  /** Project folder it reads skills from. */
  skills?: string;
  /** What the person still has to do in it. */
  note?: string;
}

/** The first `npx` run downloads the package: longer than the 10 to 15 s some agents wait for a server. */
const START_SEC = 60;
/** A headless run (compare, leaks, a build) can take minutes. */
const CALL_SEC = 300;

const plain = (l: Launch): Record<string, unknown> => ({ command: l.command, args: l.args });
const stdio = (l: Launch): Record<string, unknown> => ({ type: "stdio", ...plain(l) });
const local = (l: Launch): Record<string, unknown> => ({ type: "local", command: [l.command, ...l.args], enabled: true });
const AGENTS_SKILLS = ".agents/skills";

export const CLIENTS: readonly Client[] = [
  { id: "claude", name: "Claude Code", aliases: ["claude-code"], files: [".mcp.json"], format: "json", section: "mcpServers", entry: plain, marks: [".claude", ".mcp.json", "CLAUDE.md"], bin: ["claude"], skills: ".claude/skills", note: "Claude Code asks once to approve a project's servers. The plugin (/plugin marketplace add laaielichter/Threesmith) adds hooks and subagents too; use one of the two." },
  { id: "codex", name: "Codex", files: [".codex/config.toml"], format: "toml", section: "mcp_servers", entry: (l) => ({ ...plain(l), startup_timeout_sec: START_SEC, tool_timeout_sec: CALL_SEC }), marks: [".codex"], bin: ["codex"], skills: AGENTS_SKILLS, note: "Codex reads a project's config only in a project you trust." },
  { id: "cursor", name: "Cursor", files: [".cursor/mcp.json"], format: "json", section: "mcpServers", entry: plain, marks: [".cursor", ".cursorrules"], bin: ["cursor", "cursor-agent"], skills: AGENTS_SKILLS, note: "Switch the server on under Settings > MCP when Cursor lists it as off." },
  { id: "vscode", name: "VS Code (Copilot)", aliases: ["code", "vs-code"], files: [".vscode/mcp.json"], format: "json", section: "servers", entry: stdio, marks: [".vscode"], bin: ["code"], skills: AGENTS_SKILLS },
  { id: "copilot", name: "GitHub Copilot CLI", aliases: ["copilot-cli"], files: [".github/mcp.json"], format: "json", section: "mcpServers", entry: (l) => ({ type: "local", ...plain(l), tools: ["*"] }), marks: [".github/mcp.json", ".github/copilot-instructions.md"], bin: ["copilot"], skills: AGENTS_SKILLS },
  { id: "gemini", name: "Gemini CLI", aliases: ["gemini-cli"], files: [".gemini/settings.json"], format: "json", section: "mcpServers", entry: (l) => ({ ...plain(l), timeout: CALL_SEC * 1000 }), marks: [".gemini", "GEMINI.md"], bin: ["gemini"], skills: AGENTS_SKILLS, note: "Gemini CLI starts servers only in a folder you trust." },
  { id: "qwen", name: "Qwen Code", aliases: ["qwen-code"], files: [".qwen/settings.json"], format: "json", section: "mcpServers", entry: (l) => ({ ...plain(l), timeout: CALL_SEC * 1000 }), marks: [".qwen", "QWEN.md"], bin: ["qwen"], skills: ".qwen/skills", note: "Qwen Code starts servers only in a folder you trust." },
  { id: "opencode", name: "OpenCode", files: ["opencode.json", "opencode.jsonc", ".opencode/opencode.json", ".opencode/opencode.jsonc"], format: "json", section: "mcp", entry: local, marks: ["opencode.json", "opencode.jsonc", ".opencode"], bin: ["opencode"], skills: AGENTS_SKILLS },
  { id: "kilo", name: "Kilo Code", aliases: ["kilocode", "kilo-code"], files: ["kilo.jsonc", "kilo.json", ".kilo/kilo.jsonc", ".kilo/kilo.json"], format: "json", section: "mcp", entry: (l) => ({ ...local(l), timeout: START_SEC * 1000 }), marks: ["kilo.jsonc", "kilo.json", ".kilo", ".kilocode"], bin: ["kilo"], skills: ".kilocode/skills" },
  { id: "roo", name: "Roo Code", aliases: ["roo-code"], files: [".roo/mcp.json"], format: "json", section: "mcpServers", entry: plain, marks: [".roo", ".roomodes"], skills: ".roo/skills" },
  { id: "kiro", name: "Kiro", files: [".kiro/settings/mcp.json"], format: "json", section: "mcpServers", entry: plain, marks: [".kiro"], bin: ["kiro", "kiro-cli"], skills: ".kiro/skills" },
  { id: "junie", name: "Junie", files: [".junie/mcp/mcp.json"], format: "json", section: "mcpServers", entry: plain, marks: [".junie"], bin: ["junie"], skills: ".junie/skills" },
  { id: "droid", name: "Factory Droid", aliases: ["factory"], files: [".factory/mcp.json"], format: "json", section: "mcpServers", entry: stdio, marks: [".factory"], bin: ["droid"], skills: ".factory/skills" },
  { id: "amp", name: "Amp", files: [".amp/settings.json"], format: "json", section: "amp.mcpServers", entry: plain, marks: [".amp"], bin: ["amp"], skills: AGENTS_SKILLS, note: "Amp may ask to approve a server that comes from the project." },
  { id: "crush", name: "Crush", files: ["crush.json", ".crush.json"], format: "json", section: "mcp", entry: (l) => ({ ...stdio(l), timeout: START_SEC * 2 }), marks: ["crush.json", ".crush.json", ".crush"], bin: ["crush"], skills: ".crush/skills" },
  { id: "zed", name: "Zed", files: [".zed/settings.json"], format: "json", section: "context_servers", entry: (l) => ({ source: "custom", ...plain(l), env: {} }), marks: [".zed"], bin: ["zed"], skills: AGENTS_SKILLS },
  { id: "kimi", name: "Kimi Code", aliases: ["kimi-code"], files: [".kimi-code/mcp.json"], format: "json", section: "mcpServers", entry: plain, marks: [".kimi-code"], bin: ["kimi"], skills: AGENTS_SKILLS },
  { id: "cline", name: "Cline", global: "Cline > MCP Servers > Configure (cline_mcp_settings.json)", format: "json", section: "mcpServers", entry: plain, marks: [".clinerules"], bin: ["cline"], skills: AGENTS_SKILLS },
  { id: "windsurf", name: "Windsurf", global: "~/.codeium/windsurf/mcp_config.json", format: "json", section: "mcpServers", entry: plain, marks: [".windsurf", ".windsurfrules"], bin: ["windsurf"], skills: ".windsurf/skills" },
  { id: "antigravity", name: "Antigravity", global: "~/.gemini/config/mcp_config.json", format: "json", section: "mcpServers", entry: plain, marks: [], bin: ["agy"], skills: AGENTS_SKILLS },
  { id: "claude-desktop", name: "Claude Desktop", global: "Settings > Developer > Edit Config (claude_desktop_config.json)", format: "json", section: "mcpServers", entry: plain, marks: [], note: "Or install the .mcpb bundle of a release." },
  { id: "goose", name: "Goose", global: "~/.config/goose/config.yaml", format: "yaml", section: "extensions", entry: (l) => ({ enabled: true, type: "stdio", name: "threesmith", cmd: l.command, args: l.args, timeout: CALL_SEC }), marks: [".goosehints", ".goose"], bin: ["goose"], skills: ".goose/skills" },
  { id: "warp", name: "Warp", global: "~/.warp/.mcp.json", format: "json", section: "mcpServers", entry: plain, marks: [], bin: ["warp"], skills: AGENTS_SKILLS },
];

export const tomlOf = (c: Client, l: Launch): TomlTable => c.entry(l) as TomlTable;
