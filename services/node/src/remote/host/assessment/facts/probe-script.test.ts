import { describe, expect, it } from "vitest";

import { PROBE_SCHEMA, renderProbeScript, rootWord } from "./probe-script.js";

describe("rootWord", () => {
  it("quotes an absolute path as one shell word", () => {
    expect(rootWord({ kind: "absolute", path: "/srv/maia root" })).toBe(
      "'/srv/maia root'",
    );
  });

  it("anchors a home root at the host's home folder", () => {
    expect(rootWord({ kind: "home", segments: [".maia", "node"] })).toBe(
      `"$HOME"/'.maia/node'`,
    );
  });
});

describe("renderProbeScript", () => {
  const script = renderProbeScript({
    root: { kind: "home", segments: [".maia"] },
    unit: "maia-node.service",
  });

  it("starts with the schema line a truncated answer would lack", () => {
    expect(script).toContain(`p probe ${PROBE_SCHEMA}`);
  });

  it("probes the root the caller named", () => {
    expect(script).toContain(
      `root=${rootWord({ kind: "home", segments: [".maia"] })}`,
    );
  });
});
