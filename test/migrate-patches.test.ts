import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { formatMigrate } from "../src/migrate/format.js";
import { migratePlan } from "../src/migrate/migrate.js";
import { checkPatches, releaseOnDisk } from "../src/migrate/patches.js";
import { makeSourceFile } from "../src/review/source.js";
import { patchTarget, shaderLibText } from "../src/review/shader-lib.js";
import { project, THREE_DIR } from "./helpers.js";

/** A copy of the installed three's build as another release, with its shader text changed. */
function release(home: string, version: string, patches: [string, string][] = []): string {
  const dir = join(home, version);
  mkdirSync(join(dir, "build"), { recursive: true });
  let src = readFileSync(join(THREE_DIR, "build", "three.module.js"), "utf8");
  for (const [find, by] of patches) {
    if (!src.includes(find)) throw new Error(`${find} is not in three.module.js`);
    src = src.split(find).join(by);
  }
  writeFileSync(join(dir, "build", "three.module.js"), src);
  cpSync(join(THREE_DIR, "build", "three.core.js"), join(dir, "build", "three.core.js"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "three", version }));
  return dir;
}

const CODE = `import * as THREE from 'three';
const material = new THREE.MeshStandardMaterial();
material.onBeforeCompile = (shader) => {
  shader.fragmentShader = shader.fragmentShader.replace('vec4 diffuseColor = vec4( diffuse, opacity );', 'vec4 diffuseColor = vec4( diffuse * 0.5, opacity );');
  shader.fragmentShader = shader.fragmentShader.replace('gl_FragColor = vec4( outgoingLight, diffuseColor.a );', 'gl_FragColor = vec4( 1.0 );');
  shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\\ntransformed.y += 1.0;');
};
`;

const saved = process.env["THREESMITH_THREE_CACHE"];
afterEach(() => {
  if (saved === undefined) delete process.env["THREESMITH_THREE_CACHE"];
  else process.env["THREESMITH_THREE_CACHE"] = saved;
});

describe("shader text of a release", () => {
  it("reads the material shaders and chunks from the build, as the page gets them", () => {
    const t = shaderLibText(THREE_DIR)!;
    expect(t.lib.has("meshphysical")).toBe(true);
    expect(t.chunks.get("opaque_fragment")).toContain("gl_FragColor = vec4( outgoingLight, diffuseColor.a );");
    expect(patchTarget(t, "fragment", "#include <opaque_fragment>", "meshphysical")).toEqual({ kind: "ok" });
    expect(patchTarget(t, "fragment", "gl_FragColor = vec4( outgoingLight, diffuseColor.a );", "meshphysical")).toEqual({ kind: "in-chunk", chunk: "opaque_fragment", included: true });
    expect(patchTarget(t, "fragment", "no such line", "meshphysical")).toEqual({ kind: "missing" });
    expect(patchTarget(t, "fragment", "no such line")).toEqual({ kind: "ok" });
    expect(shaderLibText(project({ "package.json": "{}" }))).toBeUndefined();
  });

  it("finds a release in the cache by number, newest patch first", () => {
    const home = project({});
    release(home, "0.160.0");
    release(home, "0.160.1");
    expect(releaseOnDisk(160, undefined, home)).toBe(join(home, "0.160.1"));
    expect(releaseOnDisk(161, undefined, home)).toBeUndefined();
    expect(releaseOnDisk(187, { release: 187, root: THREE_DIR }, home)).toBe(THREE_DIR);
    expect(releaseOnDisk(160, undefined, join(home, "nowhere"))).toBeUndefined();
  });
});

describe("migrate checks onBeforeCompile literals against both releases", () => {
  it("says BREAKS for a literal the old release had and the new one lost, no-op for one that never matched", () => {
    const home = project({});
    release(home, "0.160.0");
    const next = release(home, "0.999.0", [["vec4 diffuseColor = vec4( diffuse, opacity );", "vec4 diffuseColor = vec4( diffuse, opacity * 1.0 );"]]);
    process.env["THREESMITH_THREE_CACHE"] = home;
    const dir = project({ "package.json": JSON.stringify({ dependencies: { three: "^0.160.0" } }), "main.js": CODE });
    const plan = migratePlan({ path: dir, from: "r160", three: next });
    expect(plan.to).toBe(999);
    expect(plan.patches).toMatchObject({ literals: 3, checked: [999, 160], missing: [] });
    expect(plan.patches!.notes.map((n) => `${n.file}:${n.line} ${n.status} ${n.stage}`)).toEqual(["main.js:4 breaks fragment", "main.js:5 dead fragment"]);
    expect(plan.patches!.notes[0]!.message).toContain("It matched in r160");
    expect(plan.patches!.notes[1]!.message).toContain("chunk `opaque_fragment`");
    const text = formatMigrate(plan);
    expect(text).toContain("onBeforeCompile patches that match nothing (2):");
    expect(text).toContain("main.js:4 BREAKS in r999");
    expect(text).toContain("main.js:5 no-op in r999");
  });

  it("says which release it could not read, and nothing at all for code without literal patches", () => {
    const home = project({});
    process.env["THREESMITH_THREE_CACHE"] = home;
    const dir = project({ "package.json": JSON.stringify({ dependencies: { three: "^0.160.0" } }), "main.js": CODE });
    const plan = migratePlan({ path: dir, from: "r160", three: THREE_DIR });
    expect(plan.patches).toMatchObject({ literals: 3, missing: [160] });
    expect(plan.patches!.notes.map((n) => n.status)).toEqual(["dead"]);
    expect(formatMigrate(plan)).toContain("were not checked against r160");
    const plain = migratePlan({ path: project({ "main.js": "import * as THREE from 'three';\nnew THREE.Scene();\n" }), from: "r160", three: THREE_DIR });
    expect(plain.patches).toBeUndefined();
    expect(formatMigrate(plain)).not.toContain("onBeforeCompile");
  });

  it("checkPatches is quiet when every literal matches in both releases", () => {
    const f = makeSourceFile("a.js", "import * as THREE from 'three';\nconst m = new THREE.MeshBasicMaterial();\nm.onBeforeCompile = (s) => { s.vertexShader = s.vertexShader.replace('#include <begin_vertex>', 'vec3 transformed = position;'); };\n");
    const c = checkPatches([f], 186, 187, { release: 187, root: THREE_DIR }, project({}));
    expect(c).toEqual({ notes: [], literals: 1, checked: [187], missing: [186] });
  });
});
