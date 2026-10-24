import { expect, type Page, test } from "@playwright/test";
import { Effect } from "effect";

import {
  installCockpitFixture,
  recordedCalls,
  SMALL_FIXTURE,
} from "./cockpit-fixture";

const SCREENSHOTS = "../../.artifacts/cockpit-screenshots";
const REFUSED = "ssh: connect to host lab.example port 22: Connection refused";

/**
 * The local Node plus three registered remote Nodes in three states. `idBase`
 * numbers vps's records from there, so vps can hold the same IDs as this computer.
 */
const install = (page: Page, idBase?: number) =>
  Effect.runPromise(
    installCockpitFixture(page, {
      ...SMALL_FIXTURE,
      remotes: [
        {
          fixture: {
            ...(idBase === undefined ? {} : { idBase }),
            projectsPerWorkspace: 1,
            sessionsPerProject: 2,
            workspaces: 1,
          },
          host: "deploy@vps.example",
          name: "vps",
          state: "ready",
        },
        {
          host: "lab.example",
          name: "lab",
          state: "ready",
          unreachable: REFUSED,
        },
        { host: "old.example", name: "old-box", state: "install_failed" },
      ],
    }),
  );

/** The `/nodes` page lists every Node; a ready one narrows the pages. */
const openNodes = async (page: Page) => {
  await page.goto("/nodes");
  await expect(
    page.getByRole("heading", { exact: true, level: 1, name: "Nodes" }),
  ).toBeVisible();
};

const nodeRow = (page: Page, name: RegExp | string) =>
  page.getByRole("button", { name });

const VPS = /^vps, Connected/u;

/** `/sessions` with every row the window fits. */
const openSessions = async (page: Page) => {
  await page.goto("/sessions?q=session_1000");
  await expect(
    page.getByRole("heading", { exact: true, level: 1, name: "Sessions" }),
  ).toBeVisible();
};

const VPS_ROW = /^Idle: Project 1000, session_1000_1, on vps/u;

/** Back from a Session, the list selects its row; x then acts on it. */
const selectedRow = (page: Page) =>
  page.getByRole("button", {
    name: /^Idle: Project 1000, session_1000_1, on vps, selected$/u,
  });

test("@desktop one window lists every Node's Sessions, narrows to one Node and starts a Session there", async ({
  page,
}) => {
  await install(page);
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => {
    errors.push(error.message);
  });
  await openNodes(page);
  await expect(nodeRow(page, VPS)).toBeVisible();
  await expect(nodeRow(page, /^This computer, Connected/u)).toBeVisible();
  await expect(nodeRow(page, /^lab, Unreachable/u)).toBeVisible();
  // A Node that is not ready has no cockpit, so nobody can choose it.
  await expect(nodeRow(page, /^old-box/u)).toHaveCount(0);
  await expect(
    page.getByRole("listitem", { name: /^old-box, Unreachable/u }),
  ).toBeVisible();
  await expect(page.getByText(`lab.example · ${REFUSED}`)).toBeVisible();
  await expect(
    page.getByText("old.example · It is install_failed, not ready."),
  ).toBeVisible();

  // Local and vps Sessions in one list, each row naming its Node.
  await page.goto("/sessions");
  await expect(page.getByText(/^\d+–\d+ of 20$/u)).toBeVisible();
  await openSessions(page);
  await expect(page.getByRole("button", { name: VPS_ROW })).toBeVisible();
  await page.screenshot({ path: `${SCREENSHOTS}/desktop-all-nodes.png` });

  // In the combined view, a Session's detail and stop go to its own Node.
  await page.getByRole("button", { name: VPS_ROW }).click();
  await expect(
    page.getByRole("region", { name: "Session session_1000_1" }),
  ).toBeVisible();
  // Recorded questions come from this computer's Node, never a remote one.
  await page.getByRole("button", { exact: true, name: "Questions" }).click();
  await expect(
    page.getByText("Questions aren’t available for remote Sessions yet."),
  ).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Questions" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await selectedRow(page).focus();
  await page.keyboard.press("x");
  await page
    .getByRole("dialog", { name: "Stop Session?" })
    .getByRole("button", { exact: true, name: "Stop" })
    .click();
  await expect(page.getByText("Stopped.", { exact: true })).toBeVisible();
  const stopsOn = async (remote?: string) => {
    const recorded = await Effect.runPromise(recordedCalls(page, remote));
    return recorded
      .filter((call) => call.method === "session.stop")
      .map((call) => call.parameters.sessionId);
  };
  expect(await stopsOn("vps")).toEqual(["session_1000_1"]);
  expect(await stopsOn()).toEqual([]);

  await openNodes(page);
  await nodeRow(page, VPS).click();
  await expect(nodeRow(page, /^vps, Connected, shown$/u)).toBeVisible();
  // The filter lives in this window, so move without reloading.
  await page
    .getByRole("navigation", { name: "Pages" })
    .getByRole("button", { exact: true, name: "Sessions" })
    .click();
  await expect(page.getByText(/^Showing vps\./u)).toBeVisible();
  await expect(
    page.getByRole("button", { name: /session_1000_0/u }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /session_4_0/u })).toHaveCount(
    0,
  );

  await page.keyboard.press("n");
  const sheet = page.getByRole("dialog", { name: "New Session" });
  await expect(
    sheet.getByRole("button", { exact: true, name: "vps" }),
  ).toHaveAttribute("aria-pressed", "true");
  await sheet
    .getByRole("button", { exact: true, name: "Project 1000" })
    .click();
  await sheet.getByRole("button", { exact: true, name: "Preview" }).click();
  await sheet
    .getByRole("button", { exact: true, name: "Create 1 Sessions" })
    .click();
  await expect(
    sheet.getByRole("list", { name: "Creation results" }).getByRole("listitem"),
  ).toHaveCount(1);
  const remote = await Effect.runPromise(recordedCalls(page, "vps"));
  const local = await Effect.runPromise(recordedCalls(page));
  expect(
    remote.filter((call) => call.method === "session.create"),
  ).toHaveLength(1);
  expect(local.filter((call) => call.method === "session.create")).toEqual([]);
  expect(local.some((call) => call.method === "node.remote.list")).toBe(true);
  await page.keyboard.press("Escape");

  await openNodes(page);
  await page.getByRole("button", { exact: true, name: "Add a Node" }).click();
  await expect(
    page.getByText(/^Add a Node from a terminal: maia node install /u),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test("@desktop the Nodes page fits a phone width and names each Node's reason", async ({
  page,
}) => {
  await install(page);
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    errors.push(error.message);
  });
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.setViewportSize({ height: 844, width: 390 });
  await openNodes(page);
  const last = page.getByRole("listitem", { name: /^old-box, Unreachable/u });
  await expect(last).toBeVisible();
  const box = await last.boundingBox();
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(390);
  await expect(page.getByText(`lab.example · ${REFUSED}`)).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > innerWidth,
  );
  expect(overflow).toBe(false);
  await page.screenshot({ path: `${SCREENSHOTS}/compact-all-nodes.png` });
  expect(errors).toEqual([]);
});

test("@desktop removing a Node after preview never sends its batch to the local Node", async ({
  page,
}) => {
  await install(page);
  await page.clock.install();
  await openNodes(page);
  await expect(nodeRow(page, VPS)).toBeVisible();
  await page.keyboard.press("n");
  const sheet = page.getByRole("dialog", { name: "New Session" });
  await sheet.getByRole("button", { exact: true, name: "vps" }).click();
  await sheet
    .getByRole("button", { exact: true, name: "Project 1000" })
    .click();
  await sheet.getByRole("button", { exact: true, name: "Preview" }).click();
  await expect(
    sheet.getByRole("button", { exact: true, name: "Create 1 Sessions" }),
  ).toBeVisible();
  await page.evaluate(() => {
    Reflect.set(Reflect.get(globalThis, "__COCKPIT_FIXTURE__"), "remotes", []);
  });
  await page.clock.fastForward(61_000);
  await expect(page.getByRole("button", { name: /^vps,/u })).toHaveCount(0);
  await expect(
    sheet.getByRole("button", { exact: true, name: "Create 1 Sessions" }),
  ).toBeDisabled();
  await expect(sheet.getByRole("alert")).toContainText(
    "The selected Node is no longer available",
  );
  const local = await Effect.runPromise(recordedCalls(page));
  expect(local.filter((call) => call.method === "session.create")).toEqual([]);
});

test("@desktop replacing a Node closes its prepared lifecycle confirmation", async ({
  page,
}) => {
  await install(page);
  await page.clock.install();
  await openSessions(page);
  await page.getByRole("button", { name: VPS_ROW }).click();
  await page.keyboard.press("Escape");
  await selectedRow(page).focus();
  await page.keyboard.press("x");
  const dialog = page.getByRole("dialog", { name: "Stop Session?" });
  await expect(dialog).toBeVisible();
  await page.evaluate(() => {
    const fixture = Reflect.get(globalThis, "__COCKPIT_FIXTURE__") as {
      remotes: { host: string; name: string }[];
    };
    const remote = fixture.remotes.find(({ name }) => name === "vps");
    if (remote !== undefined) remote.host = "replacement.example";
  });
  await page.clock.fastForward(61_000);
  await expect(dialog).toHaveCount(0);
  // The replacement Node answers in its turn; the closed dialog never returns.
  await expect(page.getByRole("button", { name: VPS_ROW })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const local = await Effect.runPromise(recordedCalls(page));
  const remote = await Effect.runPromise(recordedCalls(page, "vps"));
  expect(
    [...local, ...remote].filter(({ method }) => method === "session.stop"),
  ).toEqual([]);
});

test("@desktop a Session two Nodes hold shows once, and its page and stop are refused without asking either Node", async ({
  page,
}) => {
  await install(page, 0);
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => {
    errors.push(error.message);
  });
  await page.goto("/sessions?q=session_0_0");
  const row = page.getByRole("button", { name: /session_0_0/u });
  await expect(row).toHaveCount(1);
  // The view marks itself partial instead of merging the two records.
  await expect(page.getByText(/^Showing part of/u)).toBeVisible();
  await row.click();
  await expect(
    page.getByText(/^Two Nodes use this Session ID/u).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Session session_0_0" }),
  ).toHaveCount(0);
  await page.keyboard.press("x");
  await expect(
    page.getByText(/^Couldn’t stop\. Two Nodes use this Session ID/u),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const calls = [
    ...(await Effect.runPromise(recordedCalls(page))),
    ...(await Effect.runPromise(recordedCalls(page, "vps"))),
  ];
  expect(
    calls.filter(
      ({ method, parameters }) =>
        (method === "session.show" || method === "session.stop") &&
        parameters.sessionId === "session_0_0",
    ),
  ).toEqual([]);
  expect(errors).toEqual([]);
});

test("@desktop local Sessions keep their stream while remote Sessions never attach to it", async ({
  page,
}) => {
  await install(page);
  await openNodes(page);
  await expect(nodeRow(page, VPS)).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await page
    .getByRole("dialog", { name: "Launcher" })
    .getByRole("textbox")
    .fill("session_4_0");
  await page.keyboard.press("Enter");
  await expect(
    page
      .getByRole("region", { name: "Session session_4_0" })
      .getByText("Live", { exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+k");
  await page
    .getByRole("dialog", { name: "Launcher" })
    .getByRole("textbox")
    .fill("session_1000_1");
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("region", { name: "Session session_1000_1" }),
  ).toBeVisible();
  const attached = await page.evaluate(() => {
    const node = Reflect.get(globalThis, "__COCKPIT__") as {
      stream: { subscribes: { parameters: { sessionId: string } }[] };
    };
    return node.stream.subscribes.map(({ parameters }) => parameters.sessionId);
  });
  expect(attached.length).toBeGreaterThan(0);
  expect(attached.every((id) => id === "session_4_0")).toBe(true);
});
