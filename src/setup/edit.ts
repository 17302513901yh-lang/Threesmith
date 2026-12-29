/**
 * Edits of other programs' config files that keep everything else in them as it is: one entry put into a JSON or JSONC
 * file (comments, trailing commas, order and indentation stay), or one table into a TOML file. Pure: text in, text out.
 * The result is read back before it is returned, so a file these functions do not understand is refused, never damaged.
 */

export class ConfigEditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigEditError";
  }
}

interface Member {
  key: string;
  /** From the opening quote of the key. */
  start: number;
  valueStart: number;
  valueEnd: number;
}

/** Position after whitespace and comments. */
function skip(text: string, at: number): number {
  let i = at;
  for (;;) {
    while (i < text.length && /[\s\uFEFF]/.test(text[i]!)) i++;
    if (text.startsWith("//", i)) {
      const nl = text.indexOf("\n", i);
      i = nl < 0 ? text.length : nl + 1;
    } else if (text.startsWith("/*", i)) {
      const end = text.indexOf("*/", i + 2);
      if (end < 0) throw new ConfigEditError("a comment is not closed");
      i = end + 2;
    } else return i;
  }
}

function stringEnd(text: string, at: number): number {
  for (let i = at + 1; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === '"') return i + 1;
    else if (text[i] === "\n") break;
  }
  throw new ConfigEditError(`a string is not closed (at character ${at})`);
}

const MAX_DEPTH = 100;

/** Reads the value at `at`; returns it with where it ends. Accepts comments and trailing commas. */
function readValue(text: string, at: number, depth = 0): { value: unknown; end: number; members?: Member[] } {
  if (depth > MAX_DEPTH) throw new ConfigEditError("the file is nested too deep");
  const c = text[at];
  if (c === '"') {
    const end = stringEnd(text, at);
    try {
      return { value: JSON.parse(text.slice(at, end)) as unknown, end };
    } catch {
      throw new ConfigEditError(`a string that is not valid JSON (at character ${at})`);
    }
  }
  if (c === "{" || c === "[") {
    const close = c === "{" ? "}" : "]";
    const object = Object.create(null) as Record<string, unknown>;
    const list: unknown[] = [];
    const members: Member[] = [];
    let i = skip(text, at + 1);
    while (text[i] !== close) {
      if (i >= text.length) throw new ConfigEditError(`a "${c}" is not closed`);
      if (c === "{") {
        if (text[i] !== '"') throw new ConfigEditError(`expected a key in quotes (at character ${i})`);
        const keyEnd = stringEnd(text, i);
        const key = JSON.parse(text.slice(i, keyEnd)) as string;
        const colon = skip(text, keyEnd);
        if (text[colon] !== ":") throw new ConfigEditError(`expected ":" after "${key.slice(0, 40)}"`);
        const valueStart = skip(text, colon + 1);
        const v = readValue(text, valueStart, depth + 1);
        members.push({ key, start: i, valueStart, valueEnd: v.end });
        object[key] = v.value;
        i = skip(text, v.end);
      } else {
        const v = readValue(text, i, depth + 1);
        list.push(v.value);
        i = skip(text, v.end);
      }
      if (text[i] === ",") i = skip(text, i + 1);
      else if (text[i] !== close) throw new ConfigEditError(`expected "," or "${close}" (at character ${i})`);
    }
    return { value: c === "{" ? object : list, end: i + 1, ...(c === "{" ? { members } : {}) };
  }
  const word = /^[-+\w.]+/.exec(text.slice(at, at + 64))?.[0] ?? "";
  try {
    return { value: JSON.parse(word) as unknown, end: at + word.length };
  } catch {
    throw new ConfigEditError(`expected a value (at character ${at})`);
  }
}

/** Parses JSON with comments and trailing commas; an empty file is an empty object. */
export function parseJsonc(text: string): unknown {
  const start = skip(text, 0);
  if (start >= text.length) return {};
  const v = readValue(text, start);
  if (skip(text, v.end) < text.length) throw new ConfigEditError("there is text after the end of the JSON");
  return v.value;
}

/** The same data whatever the order of the keys. */
const canon = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x));

export const sameData = (a: unknown, b: unknown): boolean => canon(a) === canon(b);

/** The entry `section.name` of a JSONC text, or undefined. */
export function jsonEntry(text: string, section: string, name: string): unknown {
  const root = parseJsonc(text) as Record<string, unknown> | null;
  const s = root && typeof root === "object" ? (root[section] as Record<string, unknown> | undefined) : undefined;
  return s && typeof s === "object" ? s[name] : undefined;
}

/** Puts `value` at `section.name` in a JSONC text and changes nothing else. `section` is one key, dots and all. */
export function setJsonEntry(text: string, section: string, name: string, value: unknown): string {
  const start = skip(text, 0);
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  if (start >= text.length) return `${text}${JSON.stringify({ [section]: { [name]: value } }, null, 2).replace(/\n/g, eol)}${eol}`;
  const before = parseJsonc(text);
  const root = readValue(text, start);
  if (!root.members) throw new ConfigEditError("the file is not a JSON object");

  const unit = /\n([ \t]+)"/.exec(text)?.[1] ?? "  ";
  const print = (v: unknown, level: number): string => JSON.stringify(v, null, unit).replace(/\n/g, eol + unit.repeat(level));
  const at = (from: number, to: number, by: string): string => text.slice(0, from) + by + text.slice(to);
  /** A new first member of the object that opens at `open`: the only place that needs no care for commas and comments behind it. */
  const insert = (open: number, empty: boolean, key: string, v: unknown, level: number): string => {
    const pad = eol + unit.repeat(level);
    // whatever stood behind the "{" on its line goes to a line of its own; an empty object gets its "}" on one
    const rest = /^[ \t]*\r?\n/.test(text.slice(open + 1)) ? "" : empty ? eol + unit.repeat(level - 1) : pad;
    return at(open + 1, open + 1, `${pad}${JSON.stringify(key)}: ${print(v, level)}${empty ? "" : ","}${rest}`);
  };

  // a key written twice: the last one counts, as in every JSON reader
  const sec = root.members.findLast((m) => m.key === section);
  let next: string;
  if (!sec) next = insert(start, root.members.length === 0, section, { [name]: value }, 1);
  else {
    const inner = readValue(text, sec.valueStart);
    if (!inner.members) throw new ConfigEditError(`"${section}" is not an object`);
    const entry = inner.members.findLast((m) => m.key === name);
    next = entry ? at(entry.valueStart, entry.valueEnd, print(value, 2)) : insert(sec.valueStart, inner.members.length === 0, name, value, 2);
  }

  const want = { ...(before as Record<string, unknown>) };
  want[section] = { ...((want[section] as Record<string, unknown> | undefined) ?? {}), [name]: value };
  if (!sameData(parseJsonc(next), want)) throw new ConfigEditError("the edit would change more than this entry");
  return next;
}

const tomlValue = (v: string | number | boolean | readonly string[]): string =>
  Array.isArray(v) ? `[${v.map((x) => JSON.stringify(x)).join(", ")}]` : typeof v === "string" ? JSON.stringify(v) : String(v);

export type TomlTable = Record<string, string | number | boolean | readonly string[]>;

/** A table as TOML text. JSON strings are valid TOML basic strings. */
export function tomlTable(section: string, name: string, table: TomlTable): string {
  return [`[${section}.${name}]`, ...Object.entries(table).map(([k, v]) => `${k} = ${tomlValue(v)}`)].join("\n") + "\n";
}

/** Lines of the table `[section.name]` in a TOML text: from its header to the next header. */
function tomlSpan(text: string, section: string, name: string): { from: number; to: number } | undefined {
  const q = (s: string) => `(?:${s}|"${s}"|'${s}')`;
  const header = new RegExp(`^[ \\t]*\\[[ \\t]*${q(section)}[ \\t]*\\.[ \\t]*${q(name)}[ \\t]*\\][ \\t]*(?:#.*)?$`, "m");
  const m = header.exec(text);
  if (!m) return undefined;
  const body = m.index + m[0].length;
  const next = /^[ \t]*\[/m.exec(text.slice(body));
  return { from: m.index, to: next ? body + next.index : text.length };
}

/** The table `[section.name]` as it stands in the file (trimmed), or undefined. */
export function tomlEntry(text: string, section: string, name: string): string | undefined {
  const s = tomlSpan(text, section, name);
  return s ? text.slice(s.from, s.to).trim() : undefined;
}

/** Puts the table `[section.name]` in a TOML text: replaces it, or adds it at the end. */
export function setTomlEntry(text: string, section: string, name: string, table: TomlTable): string {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const block = tomlTable(section, name, table).replace(/\n/g, eol);
  const span = tomlSpan(text, section, name);
  if (span) {
    const old = text.slice(span.from, span.to);
    // a value over several lines may hold a line that looks like a header: leave such a table to a person
    if (/"""|'''|=\s*\[[^\]\n]*$/m.test(old)) throw new ConfigEditError(`[${section}.${name}] has a value over several lines; change it by hand`);
    const tail = /\s*$/.exec(old)![0];
    return text.slice(0, span.from) + block + (span.to < text.length ? tail.replace(/^\r?\n/, "") : "") + text.slice(span.to);
  }
  // "mcp_servers = { ... }" or "mcp_servers.threesmith = ..." cannot be extended by a table
  if (new RegExp(`^[ \\t]*["']?${section}["']?[ \\t]*(?:=|\\.[ \\t]*["']?${name}["']?[ \\t]*[.=])`, "m").test(text)) throw new ConfigEditError(`${section} is written inline; add the server by hand`);
  const gap = text === "" ? "" : /\n\s*\n$/.test(text) ? "" : text.endsWith("\n") ? eol : eol + eol;
  return text + gap + block;
}
