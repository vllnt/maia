import { MaiaClientError } from "@maiaos/sdk";
import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import {
  failedWith,
  fakePage,
  refused,
  type Sent,
} from "../../testing/fake-page";
import { Connection, makeConnection } from "../service";

import { FAULT_MESSAGES, faultOf, readNode } from "./read";

/** The fault of a read over the connection of a fake page whose Node answers each request with `answer`. */
const faultOfRead = (answer: (sent: Sent) => Response) => {
  const page = fakePage(answer);
  const layer = Layer.succeed(Connection, makeConnection(page.platform));
  return Effect.runPromise(
    readNode((client, options) => client.status(options)).pipe(
      Effect.flip,
      Effect.provide(layer),
    ),
  );
};

describe("a read of the Node", () => {
  it("names a structured error the Node answered as failed, never offline", async () => {
    expect(
      await faultOfRead((sent) =>
        failedWith(
          sent,
          { code: "configuration_invalid", message: "Broken." },
          500,
        ),
      ),
    ).toBe("failed");
  });

  it("names a gateway page or a timed-out read as offline", async () => {
    expect(
      await faultOfRead(
        () => new Response("<html>Bad gateway</html>", { status: 502 }),
      ),
    ).toBe("offline");
    expect(await faultOfRead(() => new Response("", { status: 503 }))).toBe(
      "offline",
    );
    expect(faultOf(new MaiaClientError("outcome_unknown", "Timed out."))).toBe(
      "offline",
    );
    expect(
      faultOf(new MaiaClientError("invalid_response", "Not an envelope.")),
    ).toBe("offline");
  });

  it("names a refusal as denied", async () => {
    expect(await faultOfRead(refused)).toBe("denied");
  });

  it("tells a person something for every fault", () => {
    expect(
      Object.values(FAULT_MESSAGES).every((message) => message.length > 0),
    ).toBe(true);
  });

  it("takes any other error for an unanswered request", () => {
    expect(faultOf(new Error("boom"))).toBe("offline");
    expect(
      faultOf(new MaiaClientError("transport_failure", "No answer.")),
    ).toBe("offline");
  });
});
