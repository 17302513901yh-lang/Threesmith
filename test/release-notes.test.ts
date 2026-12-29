import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script without types
import { releaseNotes } from "../scripts/release-notes.mjs";

const LOG = "# Changelog\n\n## 1.2.0\n\n- c\n\n### Fixes\n\n- d\n\n## 1.1.0\n\n- b\n\n## 1.0.0\n\n- a\n";

describe("release notes", () => {
  it("takes the section of the version, with its own subheadings", () => {
    expect(releaseNotes(LOG, "1.2.0", "1.1.0")).toBe("## 1.2.0\n\n- c\n\n### Fixes\n\n- d\n");
    expect(releaseNotes(LOG, "1.2.0")).not.toContain("1.1.0");
  });
  it("adds the versions that never got a release of their own", () => {
    expect(releaseNotes(LOG, "1.2.0", "1.0.0")).toContain("## 1.1.0\n\n- b\n");
    expect(releaseNotes(LOG, "1.2.0", "1.0.0")).not.toContain("- a");
  });
  it("refuses a version without a section, and package.json has one", () => {
    expect(() => releaseNotes(LOG, "9.0.0")).toThrow(/no section for version 9.0.0/);
    const { version } = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };
    expect(releaseNotes(readFileSync("CHANGELOG.md", "utf8"), version)).toContain(`## ${version}`);
  });
});
