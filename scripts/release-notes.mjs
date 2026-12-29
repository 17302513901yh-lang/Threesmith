// Prints the CHANGELOG.md sections for a release: the version itself and every version after the last release.
//   node scripts/release-notes.mjs 0.8.1 0.7.3
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** The sections from `version` down to, not including, `last` (only `version` when `last` is empty or not in the text). */
export function releaseNotes(changelog, version, last = "") {
  const sections = changelog.split(/^(?=## )/m).filter((s) => s.startsWith("## "));
  const nameOf = (s) => /^## (\S+)/.exec(s)?.[1];
  const from = sections.findIndex((s) => nameOf(s) === version);
  if (from < 0) throw new Error(`CHANGELOG.md has no section for version ${version}`);
  const to = last ? sections.findIndex((s, i) => i > from && nameOf(s) === last) : -1;
  return sections.slice(from, to < 0 ? from + 1 : to).join("").trimEnd() + "\n";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [version, last] = process.argv.slice(2);
  try {
    process.stdout.write(releaseNotes(readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8"), version ?? "", last ?? ""));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
