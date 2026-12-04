/**
 * Class names that three.js renamed or removed, in one place: the review rules and `threesmith fix` use them to find
 * and rewrite the old name, and `api` and `explain` use them to answer with the new name instead of a spelling guess.
 */

/** `<name>BufferGeometry` was renamed `<name>Geometry` in r144. */
export const BUFFER_GEOMETRY_NAMES = [
  "Box", "Sphere", "Plane", "Cylinder", "Circle", "Cone", "Torus", "TorusKnot", "Ring", "Lathe", "Extrude", "Shape", "Tube",
  "Icosahedron", "Octahedron", "Tetrahedron", "Dodecahedron", "Polyhedron", "Parametric", "Capsule", "Edges", "Wireframe",
] as const;

export const BUFFER_GEOMETRY_ALIAS_RELEASE = 144;

/** Regex alternation of the prefixes: `Box|Sphere|...`. */
export const BUFFER_GEOMETRY_PREFIXES = BUFFER_GEOMETRY_NAMES.join("|");

/** Classes removed without a single successor, with the advice the review rule gives. */
export const REMOVED_CLASSES: Record<string, { removedIn: number; fix: string }> = {
  Geometry: { removedIn: 125, fix: "Use BufferGeometry with setAttribute('position', new Float32BufferAttribute(...)) or setFromPoints()." },
  Face3: { removedIn: 125, fix: "Write indices with geometry.setIndex() and attributes with setAttribute()." },
};

export interface RenamedName {
  /** The current name, when there is exactly one. */
  to?: string;
  removedIn: number;
  /** Advice for a name without a successor. */
  fix?: string;
}

/** What became of a class name that no longer exists, or undefined when it is not a known rename or removal. */
export function renamedName(name: string): RenamedName | undefined {
  const m = /^([A-Z][A-Za-z]*)BufferGeometry$/.exec(name);
  if (m && (BUFFER_GEOMETRY_NAMES as readonly string[]).includes(m[1] ?? "")) {
    return { to: `${m[1]}Geometry`, removedIn: BUFFER_GEOMETRY_ALIAS_RELEASE };
  }
  return Object.hasOwn(REMOVED_CLASSES, name) ? REMOVED_CLASSES[name] : undefined;
}
