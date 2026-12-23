import { EXECUTOR_IDS } from "@maiaos/sdk";
import { expect, type Page, test } from "@playwright/test";

import { idOf } from "../../seed/seed.ts";
import { nodeClientOf, stopSession } from "../../stack/node.ts";
import { shot } from "../../stack/page.ts";
import {
  composer,
  expectNoHorizontalOverflow,
  expectQuiet,
  inProject,
  isMobile,
  openRail,
  seededOf,
  sidebar,
  stackOf,
  urlOf,
  watchPage,
} from "../layout/shell.ts";
import { openAsShell, sentOf } from "../layout/shell-host.ts";

/**
 * The one UI in a shell that reaches more than one Node (D-381): the page
 * runs as a shell's window (`shell-host.ts`), so it lists the Nodes the
 * local Node registered and opens each through the bridge with its own
 * target.
 */

/**
 * The Machine field in Workspace Home's header: the page-level Node choice
 * lives in page headers and create flows, never in the sidebar.
 */
const pageNode = (page: Page) =>
  page.getByRole("combobox", { exact: true, name: "Machine" });

const newSession = (page: Page) =>
  page.getByRole("region", { name: "New Session" });

const POLLED = /This Node sends no live changes here/u;

const diskWarning = () => ({
  diskFreeGib: 4.6,
  observedAt: new Date().toISOString(),
  pressure: { level: "warn", resources: ["disk"] },
});

/** The Sessions this file's tests started, which each test stops when it ends. */
const started: string[] = [];

test.afterEach(async () => {
  const stack = await stackOf();
  await Promise.all(
    started.splice(0).map((id) => stopSession(stack.node.root, id)),
  );
});

test.describe(
  "a shell that reaches more than one Node",
  { tag: "@flow:node-switch" },
  () => {
    test("shows remote host pressure and reports overload and recovery once", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const sample = {
        cpuCores: 8,
        diskFreeGib: 12,
        diskFreePercent: 12,
        diskTotalGib: 100,
        loadPerCpu: 1.25,
        memoryAvailableGib: 20,
        memoryAvailablePercent: 62.5,
        memoryTotalGib: 32,
        observedAt: new Date().toISOString(),
      };
      const fields = {
        hostHealth: {
          ...sample,
          pressure: { level: "overloaded", resources: ["cpu"] as string[] },
        },
      };
      await openAsShell(page, await urlOf("/settings/machines"), {
        remoteHealth: () => fields.hostHealth,
        silentHealth: true,
      });

      await expect
        .poll(() => sentOf(page))
        .toContainEqual({
          method: "node.status",
          target: "remote:node-c",
        });
      const notice = page
        .getByRole("status")
        .filter({ hasText: "node-b is overloaded" });
      const remoteReading = page.getByRole("listitem").filter({
        has: page.getByRole("link", { exact: true, name: "node-b" }),
      });
      await expect(remoteReading.getByRole("group")).toHaveAccessibleName(
        "CPU 1.25 load/core, RAM 37.5%, Disk 88%",
      );
      await expect(notice, "no strip across the top of the page").toHaveCount(
        0,
      );
      const offlineReading = page.getByRole("listitem").filter({
        has: page.getByRole("link", { exact: true, name: "node-c" }),
      });
      await expect(offlineReading.getByRole("group")).toHaveAccessibleName(
        "CPU unknown, RAM unknown, Disk unknown",
      );
      await expectNoHorizontalOverflow(page);

      await page
        .getByRole("button", { name: /^Inbox(, \d+ unread)?$/u })
        .click();
      const inbox = page.getByRole("dialog", { name: "Inbox" });
      const overload = inbox.getByText("node-b is overloaded", { exact: true });
      await expect(overload).toHaveCount(1);
      const reads = async () => {
        const requests = await sentOf(page);
        return requests.filter(
          ({ method, target }) =>
            method === "node.status" && target === "remote:node-b",
        ).length;
      };
      const before = await reads();
      await expect.poll(reads, { timeout: 15_000 }).toBeGreaterThan(before);
      await expect(overload).toHaveCount(1);

      fields.hostHealth = {
        ...sample,
        loadPerCpu: 0.25,
        observedAt: new Date().toISOString(),
        pressure: { level: "ok", resources: [] },
      };
      await expect(
        inbox.getByText("node-b recovered", { exact: true }),
      ).toHaveCount(1, {
        timeout: 15_000,
      });
      await expect(overload).toHaveCount(1);
      await page.keyboard.press("Escape");
      await expect(inbox).toHaveCount(0);
      await expect(notice).toHaveCount(0);
      expectQuiet(watched);
    });

    test("shows machine health directly above Settings and opens the Session behind a Node's pressure", async ({
      page,
    }, { project }) => {
      const watched = watchPage(page);
      const seeded = await seededOf();
      const sessionId = idOf(seeded, "work");
      await openAsShell(page, await inProject("web"), {
        remoteHealth: () => ({
          contributors: [
            {
              cpuPercent: 182,
              projectId: seeded.projects.web,
              rssBytes: 3 * 1024 ** 3,
              sampleWindowMs: 5000,
              sessionId,
              title: "Build the search index",
            },
          ],
          cpuCores: 8,
          loadPerCpu: 2.5,
          memoryAvailablePercent: 6,
          observedAt: new Date().toISOString(),
          pressure: { level: "overloaded", resources: ["cpu", "memory"] },
        }),
      });
      await openRail(page);
      const card = sidebar(page).getByRole("region", {
        name: "Machine health",
      });
      const nodeB = card.getByRole("listitem").filter({ hasText: "node-b" });
      await expect(nodeB.first()).toContainText("Overloaded");
      await expect(nodeB.first()).toContainText("CPU, RAM");
      await expect(nodeB.first().locator("[data-tone]")).toHaveAttribute(
        "data-tone",
        "broken",
      );
      await expect(
        card,
        "the card takes its worst machine's colour",
      ).toHaveAttribute("data-tone", "broken");
      await expect(
        card.getByRole("listitem").filter({ hasText: "node-c" }).first(),
        "a Node that does not answer says so, never healthy",
      ).toContainText("did not answer");
      const settings = sidebar(page).getByRole("link", {
        exact: true,
        name: "Settings",
      });
      const [cardBox, settingsBox] = await Promise.all([
        card.boundingBox(),
        settings.boundingBox(),
      ]);
      const gap =
        (settingsBox?.y ?? 0) - (cardBox?.y ?? 0) - (cardBox?.height ?? 0);
      expect(
        gap,
        "the card sits directly above Settings",
      ).toBeGreaterThanOrEqual(0);
      expect(gap).toBeLessThan(16);
      await expect(
        page.getByRole("status").filter({ hasText: "is overloaded" }),
      ).toHaveCount(0);
      const culprit = card.getByRole("button", {
        name: /Build the search index\s*CPU 182% · RAM 3\.0 GiB/u,
      });
      const target = await culprit.boundingBox();
      if (isMobile(page))
        expect(target?.height ?? 0, "a touch target").toBeGreaterThanOrEqual(
          44,
        );
      await expectNoHorizontalOverflow(page);
      await shot(page, `machine-health-${project.name}-light`);
      await page.emulateMedia({ colorScheme: "dark" });
      await expect(page.locator("html")).toHaveClass(/dark/u);
      await shot(page, `machine-health-${project.name}-dark`);
      await card.getByRole("button", { name: "Hide resource meters" }).click();
      await expect(
        card.getByRole("region", { name: "Resource meters" }),
      ).toHaveCount(0);
      await expect(nodeB.first()).toContainText("Overloaded");
      const earlier = await sentOf(page);
      await culprit.click();
      await expect(page).toHaveURL(new RegExp(`/s/${sessionId}`, "u"));
      await expect
        .poll(
          async () => {
            const sent = await sentOf(page);
            return sent
              .slice(earlier.length)
              .some(
                ({ method, target }) =>
                  target === "remote:node-b" &&
                  /^(?:session|turn)\./u.test(method),
              );
          },
          { message: "the Session opens through the Node that named it" },
        )
        .toBe(true);
      expectQuiet(watched);
    });

    test("switches the page to Node B, reads its Sessions through it and says it polls", async ({
      page,
    }) => {
      await openAsShell(page, await inProject("web"));
      await openRail(page);
      await expect(
        sidebar(page).getByRole("combobox"),
        "the sidebar holds Workspace and Project navigation alone",
      ).toHaveCount(0);
      if (isMobile(page)) {
        await page.keyboard.press("Escape");
        await expect(sidebar(page)).toHaveCount(0);
      }
      const field = pageNode(page);
      await expect(field).toHaveValue("local");
      await expect(field.locator("option")).toHaveText([
        "This machine",
        "node-b",
        "node-c",
      ]);
      await expect(page.getByText(POLLED)).toHaveCount(0);
      await field.selectOption("remote:node-b");
      await expect(page).toHaveURL(/\/preview\/w\/[^/?]+$/u);
      const picked = pageNode(page);
      await expect(picked).toHaveValue("remote:node-b");
      await expect(page.getByText(POLLED)).toBeVisible();
      // The note takes its own line in the header: nothing runs sideways.
      await expectNoHorizontalOverflow(page);
      await expect
        .poll(async () => {
          const sent = await sentOf(page);
          return sent.filter(
            ({ method, target }) =>
              target === "remote:node-b" && method === "session.list",
          );
        })
        .not.toHaveLength(0);
      // The Node field lists what this machine's Node registered, so it
      // reads the same Nodes after the switch. Node B's own reads (its
      // picker asks Node B which machines Node B places on) go to Node B.
      await expect(picked.locator("option")).toHaveText([
        "This machine",
        "node-b",
        "node-c",
      ]);
      const listed = await sentOf(page);
      expect(
        listed.filter(
          ({ method, target }) =>
            method === "node.remote.list" && target === "local",
        ),
      ).not.toHaveLength(0);
    });

    test("starts on the selected Node and shows only its disk warning in the composer", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await page.addInitScript(() => {
        const notices: string[] = [];
        Object.defineProperty(window, "__diskNotices", { value: notices });
        Object.defineProperty(document, "hasFocus", { value: () => false });
        class TestNotification {
          static permission = "default";
          static requestPermission() {
            TestNotification.permission = "granted";
            return Promise.resolve("granted");
          }
          constructor(title: string) {
            notices.push(title);
          }
          addEventListener() {
            /* A notice is not clicked in this test. */
          }
        }
        Object.defineProperty(window, "Notification", {
          value: TestNotification,
        });
      });
      let reading = diskWarning();
      const stack = await stackOf();
      const client = await nodeClientOf(stack.node.root);
      const key = test.info().project.name;
      const { session: local } = await client.createSession(
        {
          commandId: `command_local_health_${key}`,
          executor: EXECUTOR_IDS.codex,
          expectedRevision: "0",
          title: "Local Session",
          workspaceId: stack.seeded.workspaces.web,
        },
        { messageId: `request_local_health_${key}` },
      );
      started.push(local.id);
      await openAsShell(page, await inProject("web", `/s/${local.id}`), {
        remoteHealth: () => reading,
      });
      const dismiss = page.getByRole("button", {
        name: "Dismiss disk space notice",
      });
      const warn = page.getByRole("status").filter({
        hasText: "node-b is almost out of disk space · 4.6 GiB free",
      });
      await openRail(page);
      await expect(
        sidebar(page)
          .getByRole("region", { name: "Machine health" })
          .getByRole("listitem")
          .filter({ hasText: "node-b" })
          .first(),
        "the sidebar card names Node B's disk pressure",
      ).toContainText(/Under pressure\s*disk/u);
      if (isMobile(page)) await page.keyboard.press("Escape");
      await expect(composer(page)).toBeVisible();
      await expect(dismiss).toHaveCount(0);
      await page.goto(await inProject("web", "/new"));
      const field = newSession(page).getByLabel("Run on", { exact: true });
      await expect(field).toHaveValue("local");
      await field.selectOption("remote:node-b");
      await expect(page).toHaveURL(/\/preview\/w\/[^/?]+\/new$/u);
      await expect(
        newSession(page).getByLabel("Run on", { exact: true }),
      ).toHaveValue("remote:node-b");
      await expect(newSession(page).getByText(POLLED)).toBeVisible();
      await expect(
        newSession(page)
          .getByRole("list", { name: "Placement on this Node" })
          .or(newSession(page).getByText(/did not answer|does not offer/u)),
      ).toBeVisible();
      await newSession(page).getByRole("link").first().click();
      await expect(page).toHaveURL(/\/s\/new$/u);
      const message = composer(page);
      await message.fill("A first turn on Node B");
      await page.getByRole("button", { name: "Send message" }).click();
      await expect(page).toHaveURL(/\/s\/(?!new)[^/?]+$/u, {
        timeout: 30_000,
      });
      const sessionId = new URL(page.url()).pathname.split("/").at(-1);
      if (sessionId !== undefined) started.push(sessionId);
      await expect(warn).toBeVisible();
      await expect(page).toHaveTitle(/^\(\d+\) /u);
      await expectNoHorizontalOverflow(page);
      await dismiss.click();
      await expect(warn).toHaveCount(0);
      await page
        .getByRole("button", { name: /^Inbox(, \d+ unread)?$/u })
        .click();
      const inbox = page.getByRole("dialog", { name: "Inbox" });
      await expect(
        inbox.getByText("node-b is almost out of disk space", { exact: true }),
      ).toHaveCount(1);
      await expect
        .poll(() => page.evaluate(() => Notification.permission))
        .toBe("default");
      await inbox.getByRole("button", { name: "Turn on" }).click();
      await expect
        .poll(() => page.evaluate(() => Notification.permission))
        .toBe("granted");
      await page.keyboard.press("Escape");
      reading = {
        ...diskWarning(),
        diskFreeGib: 3.9,
        pressure: { level: "overloaded", resources: ["disk"] },
      };
      await expect(
        page.getByText("node-b is low on disk space · 3.9 GiB free", {
          exact: true,
        }),
      ).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(() => Reflect.get(window, "__diskNotices") as unknown),
        )
        .toContain("node-b is overloaded");
      const sent = await sentOf(page);
      const writes = sent.filter(({ method }) =>
        ["session.create", "session.start", "turn.send"].includes(method),
      );
      expect(writes.map(({ method }) => method)).toStrictEqual([
        "session.create",
        "session.start",
        "turn.send",
      ]);
      expect(new Set(writes.map(({ target }) => target))).toStrictEqual(
        new Set(["remote:node-b"]),
      );
      expectQuiet(watched);
    });

    test("shows a Node the shell cannot reach as offline, and switches back", async ({
      page,
    }) => {
      await openAsShell(page, await inProject("web"));
      const offline = page
        .getByTestId("chat")
        .getByText("The Node did not answer. Check that it is running.");
      await pageNode(page).selectOption("remote:node-c");
      await expect(offline).toBeVisible();
      const node = pageNode(page);
      await expect(node).toHaveValue("remote:node-c");
      await node.selectOption("local");
      await expect(pageNode(page)).toHaveValue("local");
      await expect(offline).toHaveCount(0);
    });
  },
);
