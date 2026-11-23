import { makeAgentsView } from "@maiaos/client-core/records";
import { Effect, Schema } from "effect";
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

import { nodeNameOf, readOnce } from "./client.js";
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
    ["resource_not_found", "not_found"],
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

describe("a one-shot read", () => {
  it("gives the answer of the SDK read it wraps, with the options it passes on", async () => {
    const { client, requests } = reading();
    const items = await Effect.runPromise(
      readOnce((options) => client.listProjects({ limit: 5 }, options)),
    );
    expect(items.items).toEqual([makeProject()]);
    expect(requests[0]?.messageId).toMatch(/_[0-9a-f]{32}$/u);
  });

  it.each([
    ["role_denied", "denied"],
    ["unsupported_method", "unavailable"],
    ["storage_failure", "offline"],
  ])("names a %s answer %s", async (code, fault) => {
    const { client } = reading({ "project.list": code });
    const read = readOnce((options) =>
      client.listProjects({ limit: 5 }, options),
    );
    expect(await Effect.runPromise(Effect.flip(read))).toBe(fault);
  });
});

const Steered = Schema.Struct({ steered: Schema.Boolean });

/** The operation of a method this SDK has no typed call for. */
const steer = (parameters: object = {}) => ({
  method: "steer.send",
  parameters,
  result: Steered,
});

/** The options a typed SDK call takes, for a request this SDK has no typed call for. */
const OPTIONS = { messageId: "request_untyped" };

describe("the host's clients", () => {
  it("send a typed call and an untyped request through the one transport", async () => {
    const fixture = answerFrom(FIXTURE_NODE);
    const { calls, client, request, requests } = scriptedReads(
      (method, parameters) =>
        method === "steer.send"
          ? { result: { method, steered: true } }
          : fixture(method, parameters),
    );
    await expect(request(steer({ text: "go" }), OPTIONS)).resolves.toEqual({
      steered: true,
    });
    const { items } = await client.listProjects(
      { limit: 1 },
      { messageId: "request_typed" },
    );
    expect(items).toEqual([makeProject()]);
    expect(calls).toEqual(["steer.send", "project.list"]);
    expect(requests[0]).toMatchObject({
      messageId: "request_untyped",
      parameters: { text: "go" },
    });
  });

  it("fail an untyped request whose result is not the schema's, so no unchecked data reaches a screen", async () => {
    const { request } = scriptedReads(() => ({
      result: { steered: "yes" },
    }));
    await expect(request(steer(), OPTIONS)).rejects.toMatchObject({
      code: "invalid_response",
    });
  });

  it("abort an untyped request with its signal", async () => {
    const { request } = scriptedReads(() => ({ result: { steered: true } }));
    const controller = new AbortController();
    controller.abort();
    await expect(
      request(steer(), { ...OPTIONS, signal: controller.signal }),
    ).rejects.toMatchObject({ code: "cancelled" });
  });

  it("report a refused protocol version from an untyped request", async () => {
    const { request, skews } = reading({
      "steer.send": "protocol_incompatible",
    });
    await expect(request(steer(), OPTIONS)).rejects.toThrow();
    expect(skews).toEqual(["skew"]);
  });
});

describe("the name the Node gives itself", () => {
  it("is the profile its status reports, read through the transport", async () => {
    const { calls, client } = reading();
    expect(await Effect.runPromise(nodeNameOf(client))).toBe("default");
    expect(calls).toEqual(["node.status"]);
  });

  it.each(["authorization_failed", "unsupported_method", "storage_failure"])(
    "is not given when the Node answers %s, so the host's label stands",
    async (code) => {
      const { client } = reading({ "node.status": code });
      expect(
        await Effect.runPromise(Effect.flip(nodeNameOf(client))),
      ).toMatchObject({ _tag: "NodeStatusClientError" });
    },
  );

  it("is not given by a Node that does not answer", async () => {
    const { client } = scriptedReads(() => ({ silence: true }));
    expect(
      await Effect.runPromise(Effect.flip(nodeNameOf(client))),
    ).toMatchObject({ _tag: "NodeStatusClientError" });
  });

  it("reports a refused protocol version from the name read", async () => {
    const { client, skews } = reading({
      "node.status": "protocol_incompatible",
    });
    await Effect.runPromise(Effect.flip(nodeNameOf(client)));
    expect(skews).toEqual(["skew"]);
  });
});

const Probe = () => <p>{useHost().identity.label}</p>;

describe("the host provider", () => {
  it("gives its screens the host's label until the Node names itself", () => {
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
