import { expect, type Page, test } from "@playwright/test";
import { Effect } from "effect";

import {
  installCockpitFixture,
  recordedCalls,
  SMALL_FIXTURE,
} from "./cockpit-fixture";

const SCREENSHOTS = "../../.artifacts/cockpit-screenshots";
const REFUSED = "ssh: connect to host lab.example port 22: Connection refused";

/** The local Node plus three registered remote Nodes in three states. */
const install = (page: Page) =>
  Effect.runPromise(
    installCockpitFixture(page, {
      ...SMALL_FIXTURE,
      remotes: [
        {
          fixture: {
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

const work = (page: Page) =>
  page.getByRole("region", { exact: true, name: "Work" });

const nodes = (page: Page) =>
  work(page).getByRole("group", { exact: true, name: "Nodes" });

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
  await page.goto("/");
  await expect(
    nodes(page).getByRole("button", { name: "vps · ready" }),
  ).toBeVisible();
  await expect(
    nodes(page).getByRole("button", { name: "This computer · ready" }),
  ).toBeVisible();
  await expect(
    nodes(page).getByRole("button", { name: "lab · unreachable" }),
  ).toBeVisible();
  await expect(
    nodes(page).getByRole("button", { name: "old-box · unreachable" }),
  ).toBeDisabled();
  await expect(
    work(page).getByText(`lab (lab.example) is unreachable: ${REFUSED}`),
  ).toBeVisible();
  await expect(
    work(page).getByText(
      "old-box (old.example) is unreachable: It is install_failed, not ready.",
    ),
  ).toBeVisible();

  // 18 local Sessions and 2 on vps, in one list, each row naming its Node.
  await work(page).getByRole("button", { name: "All Sessions 20" }).click();
  await expect(
    work(page).getByRole("button", {
      name: /^idle: Project 1000, session_1000_1, on vps$/u,
    }),
  ).toBeVisible();
  await page.screenshot({ path: `${SCREENSHOTS}/desktop-all-nodes.png` });

  // In the combined view, a Session's detail and stop go to its own Node.
  await work(page)
    .getByRole("button", {
      name: /^idle: Project 1000, session_1000_1, on vps$/u,
    })
    .click();
  await expect(
    page.getByRole("region", { name: "Session session_1000_1" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("x");
  await page
    .getByRole("dialog", { name: "Stop Session" })
    .getByRole("button", { exact: true, name: "Stop Session" })
    .click();
  await expect(
    work(page).getByText(/^Stopped session_1000_1 \(receipt /u),
  ).toBeVisible();
  const stopsOn = async (remote?: string) => {
    const recorded = await Effect.runPromise(recordedCalls(page, remote));
    return recorded
      .filter((call) => call.method === "session.stop")
      .map((call) => call.parameters.sessionId);
  };
  expect(await stopsOn("vps")).toEqual(["session_1000_1"]);
  expect(await stopsOn()).toEqual([]);

  await nodes(page).getByRole("button", { name: "vps · ready" }).click();
  await work(page).getByRole("button", { name: "All Sessions 2" }).click();
  await expect(
    work(page).getByRole("button", { name: /session_1000_0/u }),
  ).toBeVisible();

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

  await work(page).getByRole("button", { name: "Add a Node" }).click();
  await expect(
    work(page).getByText(/^Add a Node from a terminal: maia node add /u),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test("@desktop the compact Work sheet wraps the Node filter and names each Node's reason", async ({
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
  await page.goto("/");
  await page.getByRole("button", { exact: true, name: "Work" }).click();
  const sheet = page.getByRole("dialog", { name: "Work" });
  const group = sheet.getByRole("group", { exact: true, name: "Nodes" });
  const last = group.getByRole("button", { name: "old-box · unreachable" });
  await expect(last).toBeVisible();
  const [box, bounds] = await Promise.all([
    last.boundingBox(),
    sheet.boundingBox(),
  ]);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(
    (bounds?.x ?? 0) + (bounds?.width ?? 0),
  );
  await expect(
    sheet.getByText(`lab (lab.example) is unreachable: ${REFUSED}`),
  ).toBeVisible();
  await page.screenshot({ path: `${SCREENSHOTS}/compact-all-nodes.png` });
  expect(errors).toEqual([]);
});

test("@desktop removing a Node after preview never sends its batch to the local Node", async ({
  page,
}) => {
  await install(page);
  await page.clock.install();
  await page.goto("/");
  await expect(
    nodes(page).getByRole("button", { name: "vps · ready" }),
  ).toBeVisible();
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
  await expect(
    nodes(page).getByRole("button", { name: "vps · ready" }),
  ).toHaveCount(0);
  await expect(
    sheet.getByRole("button", { exact: true, name: "Create 1 Sessions" }),
  ).toBeDisabled();
  await expect(sheet.getByRole("alert")).toContainText(
    "The selected Node is no longer available",
  );
  const local = await Effect.runPromise(recordedCalls(page));
  expect(local.filter((call) => call.method === "session.create")).toEqual([]);
});
