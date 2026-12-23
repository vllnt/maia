import { MAIA_PROTOCOL_VERSION } from "@maiaos/sdk";
import { expect, type Page, test } from "@playwright/test";

import { type Harness, startHarness, watchPage } from "./test-node/harness.js";
import { overrideMethod } from "./test-node/relay.js";
import { SEEDED } from "./test-node/seed/seed.js";

/**
 * The harness conventions every screen's spec builds on: a feature area's
 * seed runs after the base seed, and a spec answers one method in place of
 * the Node and leaves the rest to the relay.
 */
const run: { errors: string[]; harness?: Harness } = { errors: [] };

const harnessOf = (): Harness => {
  if (run.harness === undefined)
    throw new Error("The test Node did not start.");
  return run.harness;
};

const open = async (page: Page) => {
  await page.goto(harnessOf().site.origin);
};

test.describe("the test Node harness", () => {
  test.beforeAll(async () => {
    run.harness = await startHarness({ probe: true });
  });

  test.afterAll(async () => {
    await run.harness?.stop();
  });

  test.beforeEach(async ({ page }) => {
    run.errors = await watchPage(page, harnessOf());
  });

  test.afterEach(() => {
    expect(run.errors, "console errors").toEqual([]);
  });

  test("runs the seed of each feature area after the base seed", () => {
    expect(harnessOf().seeded).toEqual(
      expect.arrayContaining(["routines", "sessions"]),
    );
  });

  test("answers one method with a result and gives it the request's parameters", async ({
    page,
  }) => {
    const received: unknown[] = [];
    await overrideMethod(page, "agents.list", (parameters) => {
      received.push(parameters);
      return { result: { items: [], method: "agents.list" } };
    });
    await open(page);
    await expect(
      page.getByText("No Agents in this Project yet."),
    ).toBeVisible();
    await expect(page.getByText(SEEDED.agent)).toHaveCount(0);
    expect(received[0]).toMatchObject({ projectId: expect.any(String) });
  });

  test("answers a refusal, then lets the next call through to the Node", async ({
    page,
  }) => {
    const calls: number[] = [];
    await overrideMethod(page, "agents.list", (_parameters, call) => {
      calls.push(call);
      return call === 0 ? { refusal: "role_denied" } : undefined;
    });
    await open(page);
    await expect(page.getByText("Not allowed")).toBeVisible();
    await page.reload();
    await expect(page.getByText(SEEDED.agent)).toBeVisible();
    expect(calls).toEqual([0, 1]);
  });

  test("answers a method the protocol does not define yet, and still relays the others to the Node", async ({
    page,
  }) => {
    await overrideMethod(page, "goal.show", (parameters) => ({
      result: { goal: "Ship the panel", method: "goal.show", parameters },
    }));
    await open(page);
    const post = (method: string, parameters: object) =>
      page.evaluate(
        async ({ body, path }) => {
          const response = await fetch(path, {
            body: new Blob([JSON.stringify(body)], {
              type: "application/json",
            }),
            method: "POST",
          });
          const answer: unknown = await response.json();
          return answer;
        },
        {
          body: {
            kind: "request",
            messageId: `request_${method.replace(".", "_")}`,
            payload: { method, parameters },
            protocolVersion: MAIA_PROTOCOL_VERSION,
          },
          path: "/panel/api/operations",
        },
      );
    expect(await post("goal.show", { sessionId: "session_one" })).toMatchObject(
      {
        correlationId: "request_goal_show",
        payload: {
          ok: true,
          result: {
            goal: "Ship the panel",
            method: "goal.show",
            parameters: { sessionId: "session_one" },
          },
        },
      },
    );
    expect(await post("node.status", {})).toMatchObject({
      payload: { ok: true, result: { method: "node.status" } },
    });
  });

  test("renders the result a screen gets for a method the protocol lacks through host.request", async ({
    page,
  }) => {
    const received: unknown[] = [];
    await overrideMethod(page, "goal.show", (parameters) => {
      received.push(parameters);
      return { result: { goal: "Ship the panel", method: "goal.show" } };
    });
    await page.goto(`${harnessOf().site.origin}/probe/`);
    await expect(page.getByText("Ship the panel")).toBeVisible();
    expect(received).toEqual([{ sessionId: "session_one" }]);
  });

  test("shows no data a screen's schema does not accept through host.request", async ({
    page,
  }) => {
    await overrideMethod(page, "goal.show", () => ({ result: { goal: 7 } }));
    await page.goto(`${harnessOf().site.origin}/probe/`);
    await expect(page.getByText("Failed: invalid_response")).toBeVisible();
  });

  test("fails the request of a method the Node never answers", async ({
    page,
  }) => {
    await overrideMethod(page, "agents.list", () => ({ silence: true }));
    await open(page);
    await expect(page.getByText("Node not answering")).toBeVisible();
    run.errors = run.errors.filter((text) => !text.includes("net::ERR_FAILED"));
  });
});
