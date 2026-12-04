import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import { failedWith, fakePage, type Sent } from "../../testing/fake-page";

import { registerRepository } from "./commands";

const payloadOf = (sent: Sent): object => {
  const payload: unknown = Reflect.get(JSON.parse(sent.body), "payload");
  if (typeof payload !== "object" || payload === null)
    throw new Error("The page sent no payload.");
  return payload;
};

/** A Node that refuses the registration, so the test reads what the page asked and what it says back. */
const registered = async () => {
  const page = fakePage((sent) =>
    failedWith(sent, {
      code: "invalid_request",
      message: "The folder holds no Git repository.",
    }),
  );
  const failure = await Effect.runPromise(
    registerRepository({ name: "Web", path: "/code/web" }).pipe(
      Effect.flip,
      Effect.provide(Layer.succeed(Connection, makeConnection(page.platform))),
    ),
  );
  const [request] = page.sent;
  if (request === undefined) throw new Error("The page sent nothing.");
  return { failure, payload: payloadOf(request) };
};

describe("adding a Project", () => {
  it("registers the folder under its name, as a new Project", async () => {
    const { payload } = await registered();
    expect(Reflect.get(payload, "method")).toBe("project.register");
    expect(Reflect.get(payload, "parameters")).toMatchObject({
      expectedRevision: "0",
      name: "Web",
      rootPath: "/code/web",
    });
  });

  it("gives the Node's refusal back in words", async () => {
    const { failure } = await registered();
    expect(`${failure.text} ${failure.detail ?? ""}`).toContain(
      "The folder holds no Git repository.",
    );
  });
});
