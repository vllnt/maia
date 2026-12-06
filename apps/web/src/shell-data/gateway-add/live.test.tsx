import { Layer, ManagedRuntime } from "effect";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import { type HostPage, PageHost } from "../../host";
import type { GatewayAddHook } from "../../preview-shell/gateway-add";
import { fakePage } from "../../testing/fake-page";

import { liveGatewayAddOf } from "./live";

/** A page over a Node that answers nothing; with `secretEntry`, the Desktop's page of its own Node. */
const pageOf = (secretEntry: boolean): HostPage => {
  const connection = makeConnection(fakePage(() => Response.json({})).platform);
  return {
    connection,
    runtime: ManagedRuntime.make(Layer.succeed(Connection, connection)),
    ...(secretEntry ? { secretEntry: true as const } : {}),
  };
};

/** Whether the hook's add takes the key itself, read from one render on `page`. */
const takesKeyOn = (page: HostPage, hook: GatewayAddHook) => {
  const Probe = () => <p>{String(hook().takesKey === true)}</p>;
  return renderToStaticMarkup(
    <PageHost page={page}>
      <Probe />
    </PageHost>,
  );
};

describe("the live add a page gets", () => {
  it("is none without a page", () => {
    expect(liveGatewayAddOf()).toBeUndefined();
  });

  it("takes the key itself where the shell takes a secret's value, and its variable elsewhere", () => {
    const desktop = pageOf(true);
    const browser = pageOf(false);
    const keyed = liveGatewayAddOf(desktop);
    const byVariable = liveGatewayAddOf(browser);
    if (keyed === undefined || byVariable === undefined)
      throw new Error("A page gets a live add.");
    expect(takesKeyOn(desktop, keyed)).toBe("<p>true</p>");
    expect(takesKeyOn(browser, byVariable)).toBe("<p>false</p>");
  });
});
