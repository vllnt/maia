import { expect, type Page, test } from "@playwright/test";

import { stopSession } from "../node.ts";

import {
  composer,
  expectNoHorizontalOverflow,
  expectQuiet,
  inProject,
  isMobile,
  openRail,
  sidebar,
  stackOf,
  urlOf,
  watchPage,
} from "./shell.ts";
import { openAsShell, sentOf } from "./shell-host.ts";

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
      await expect(notice).toContainText("node-b is overloaded · CPU", {
        timeout: 4500,
      });
      const remoteReading = page.getByRole("listitem").filter({
        has: page.getByRole("link", { exact: true, name: "node-b" }),
      });
      await expect(remoteReading.getByRole("group")).toHaveAccessibleName(
        "CPU 1.25 load/core, RAM 37.5%, Disk 88%",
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

    test("starts a Session on the Node picked in New Session", async ({
      page,
    }) => {
      await openAsShell(page, await inProject("web", "/new"));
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
    });

    test("shows a Node the shell cannot reach as offline, and switches back", async ({
      page,
    }) => {
      await openAsShell(page, await inProject("web"));
      await pageNode(page).selectOption("remote:node-c");
      await expect(
        page.getByText("The Node did not answer. Check that it is running."),
      ).toBeVisible();
      const node = pageNode(page);
      await expect(node).toHaveValue("remote:node-c");
      await node.selectOption("local");
      await expect(pageNode(page)).toHaveValue("local");
      await expect(
        page.getByText("The Node did not answer. Check that it is running."),
      ).toHaveCount(0);
    });
  },
);
