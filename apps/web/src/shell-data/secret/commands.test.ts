import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import {
  failedWith,
  fakePage,
  type Sent,
  succeeded,
} from "../../testing/fake-page";

import { setSecret } from "./commands";

/** A plainly fake value: the test looks for it where it must never be. */
const FAKE_VALUE = "fake-value-not-a-secret-0000";
const AT = "2026-12-05T12:00:00.000Z";
const DIGEST = `sha256:${"b".repeat(64)}`;
const ORIGIN = "https://api.example.com";

type Body = {
  readonly method: string;
  readonly parameters: Record<string, unknown>;
};

const bodyOf = ({ body }: Sent): Body => {
  const parsed: unknown = JSON.parse(body);
  const { payload } = parsed as { readonly payload: Body };
  return payload;
};

/** The Node's preview: the scope it took from the open request for the name. */
const previewOf = (name: string) => ({
  actorId: "actor_local_user",
  expectedRevision: "0",
  expiresAt: "2026-12-05T12:05:00.000Z",
  header: "authorization",
  inputDigest: DIGEST,
  issuedAt: AT,
  method: "secret.set.preview",
  name,
  origin: ORIGIN,
  projectId: "project_web",
  workspaceId: "workspace_home",
});

const confirmedOf = (name: string, commandId: string) => ({
  commandId,
  delivery: "new",
  header: "authorization",
  inputDigest: DIGEST,
  method: "secret.set.confirm",
  name,
  origin: ORIGIN,
  projectId: "project_web",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId,
    createdAt: AT,
    eventCursor: "4",
    method: "secret.set.confirm",
    receiptId: "receipt_secret_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: name, type: "secret" },
    updatedAt: AT,
  },
  workspaceId: "workspace_home",
});

const run = <TValue, TError>(
  answer: (sent: Sent) => Response,
  program: Effect.Effect<TValue, TError, Connection>,
) => {
  const page = fakePage(answer);
  const layer = Layer.succeed(Connection, makeConnection(page.platform));
  return Effect.runPromise(
    Effect.result(program).pipe(Effect.provide(layer)),
  ).then((result) => ({ page, result }));
};

/** A Node that previews and confirms every set. */
const settingNode = (sent: Sent) => {
  const { method, parameters } = bodyOf(sent);
  const name = String(parameters.name);
  return method === "secret.set.preview"
    ? succeeded(sent, previewOf(name))
    : succeeded(sent, confirmedOf(name, String(parameters.commandId)));
};

describe("setting a secret a Session asked for", () => {
  it("previews where the value goes, then confirms that preview under one command, as the CLI does", async () => {
    const { page, result } = await run(
      settingNode,
      setSecret({ name: "API_TOKEN", origin: ORIGIN }, FAKE_VALUE),
    );
    expect(result).toMatchObject({
      success: {
        delivery: "new",
        name: "API_TOKEN",
        receiptId: "receipt_secret_01",
      },
    });
    const [preview, confirm] = page.sent.map(bodyOf);
    expect(preview).toStrictEqual({
      method: "secret.set.preview",
      parameters: {
        commandId: confirm?.parameters.commandId,
        name: "API_TOKEN",
        origin: ORIGIN,
      },
    });
    // The confirmation repeats the preview the Node bound and adds the value alone.
    expect(confirm).toStrictEqual({
      method: "secret.set.confirm",
      parameters: {
        commandId: preview?.parameters.commandId,
        expectedRevision: "0",
        expiresAt: "2026-12-05T12:05:00.000Z",
        header: "authorization",
        inputDigest: DIGEST,
        name: "API_TOKEN",
        origin: ORIGIN,
        projectId: "project_web",
        secretValue: FAKE_VALUE,
        workspaceId: "workspace_home",
      },
    });
    expect(
      page.sent.filter(({ body }) => body.includes(FAKE_VALUE)),
    ).toHaveLength(1);
  });

  it("names the header the person chose", async () => {
    const { page } = await run(
      settingNode,
      setSecret(
        { header: "x-api-key", name: "API_TOKEN", origin: ORIGIN },
        FAKE_VALUE,
      ),
    );
    expect(page.sent.map(bodyOf)[0]?.parameters.header).toBe("x-api-key");
  });

  it("sends no value when the Node refuses the preview, and its words carry none", async () => {
    const { page, result } = await run(
      (sent) =>
        failedWith(sent, {
          code: "secret_already_set",
          message: "API_TOKEN already holds a value.",
        }),
      setSecret({ name: "API_TOKEN", origin: ORIGIN }, FAKE_VALUE),
    );
    expect(page.sent.map((sent) => bodyOf(sent).method)).toStrictEqual([
      "secret.set.preview",
    ]);
    expect(JSON.stringify(result)).not.toContain(FAKE_VALUE);
    expect(result).toMatchObject({
      failure: { text: "API_TOKEN already holds a value." },
    });
  });
});
