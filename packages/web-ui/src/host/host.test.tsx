import { makeAgentsView } from "@maiaos/client-core/records";
import { Effect } from "effect";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  answerFrom,
  FIXTURE_NODE,
  makeProject,
  PROJECT,
} from "../testing/fixture-node.js";
import { scriptedReads } from "../testing/scripted-reads.js";
import { settledState } from "../testing/settled-state.js";

import { MaiaHost, useHost } from "./host.js";

const reading = (refusals: Readonly<Record<string, string>> = {}) =>
  scriptedReads(answerFrom(FIXTURE_NODE, refusals));

describe("the host's reads", () => {
  it("lists the Projects and the Sessions of a Project through the transport", async () => {
    const { calls, reads } = reading();
    expect(await Effect.runPromise(reads.projects)).toEqual([makeProject()]);
    expect(await Effect.runPromise(reads.sessions(PROJECT))).toHaveLength(1);
    expect(calls).toEqual(["project.list", "session.list"]);
  });

  it.each([
    ["unsupported_method", "unavailable"],
    ["authorization_failed", "denied"],
    ["storage_failure", "offline"],
  ])("names a %s answer %s", async (code, fault) => {
    const { reads, skews } = reading({ "project.list": code });
    expect(await Effect.runPromise(Effect.flip(reads.projects))).toBe(fault);
    expect(skews).toEqual([]);
  });

  it("names a Node that does not answer offline", async () => {
    const { reads } = scriptedReads(() => ({ silence: true }));
    expect(await Effect.runPromise(Effect.flip(reads.projects))).toBe(
      "offline",
    );
  });

  it("reports a refused protocol version from a one-shot read", async () => {
    const { reads, skews } = reading({
      "project.list": "protocol_incompatible",
    });
    await Effect.runPromise(Effect.flip(reads.projects));
    expect(skews).toEqual(["skew"]);
  });

  it("reports a refused protocol version from a records view", async () => {
    const { reads, skews } = reading({
      "agents.list": "protocol_incompatible",
    });
    const state = await settledState(reads, (emit) =>
      makeAgentsView({ projectId: PROJECT }, emit),
    );
    expect(state.capability).toBe("offline");
    expect(skews).toEqual(["skew"]);
  });
});

const Probe = () => <p>{useHost().identity.label}</p>;

describe("the host provider", () => {
  it("gives its screens the Node identity", () => {
    const { transport } = reading();
    expect(
      renderToStaticMarkup(
        <MaiaHost identity={{ label: "Local Node" }} transport={transport}>
          <Probe />
        </MaiaHost>,
      ),
    ).toBe("<p>Local Node</p>");
  });

  it("fails loudly for a screen rendered outside it", () => {
    expect(() => renderToStaticMarkup(<Probe />)).toThrow("<MaiaHost>");
  });
});
