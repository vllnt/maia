/**
 * The single owner of the test-quality rules' documentation anchors and
 * naming conventions (R0b TQ0, TQ1-A).
 */
export const testQualityPolicy = Object.freeze({
  anchors: Object.freeze({
    baseline: "baseline",
    doubles: "doubles",
    time: "time",
  }),
  document: "docs/contributing/testing.mdx",
  /**
   * Owned type names that alias an OS or vendor facility and nothing more. A test may
   * fake one through the narrow port the production code declares; the
   * reason says which.
   */
  facilityTypes: Object.freeze({
    ["ProcfsFileHandle"]:
      "node:fs FileHandle for procfs reads, injected through the ProcfsFileOpener port (runtime/process/resource/tree/process-identity.ts)",
  }),
  /**
   * A wall-clock timer is a hang guard, not a sleep, when the function that
   * starts it or the binding that holds it says so: `withDeadline`,
   * `hangGuard`, `deadline = setTimeout(...)`.
   */
  hangGuardName: /deadline|guard/iu,
});

/** @typedef {"baseline" | "doubles" | "time"} TestAnchor */

/** @param {TestAnchor} anchor */
export const testLink = (anchor) =>
  `${testQualityPolicy.document}#${testQualityPolicy.anchors[anchor]}`;
