import { rm } from "node:fs/promises";

import { EXECUTOR_IDS } from "@maiaos/sdk";
import { expect, type Page, test } from "@playwright/test";

import { CODEX_DRIVER_SOURCE } from "../codex/codex-driver.ts";
import { type ProjectKey, PROJECTS, replyTo } from "../flows/fixture.ts";
import type { BareProject } from "../seed/seed.ts";
import { type NodeOptions, runCli } from "../stack/node.ts";
import {
  freshCode,
  signInUrl,
  type StackOf,
  startBareStack,
  workspaceUrl,
} from "../stack/stack.ts";

import {
  composer,
  expectQuiet,
  openRail,
  ownWords,
  projectRow,
  sidebar,
  watchPage,
  whenHydrated,
} from "./layout/shell.ts";

/**
 * The owner's top journey, a regression gate that the required CI job runs:
 * a person opens the app with a fresh profile, picks the Project, starts a
 * Session, gets a reply to a first and a second message, and sees the
 * conversation again after a reload. Then the ways a start can fail, each
 * of which must say why on the page. Each describe runs its own fresh Node
 * (`startBareStack`) with the stand-in Codex (`codex-driver.ts`), which
 * answers `Heard: <words>` with no vendor CLI and no network, so every run
 * starts a new Session. Playwright gives each test a fresh browser context.
 */
const WEB = PROJECTS.web.name;

type Bare = StackOf<Readonly<Record<"docs" | "web", BareProject>>>;

/**
 * Starts a fresh Node for the describe, runs `prepare` on it, and stops it
 * after the describe's last test, unless a test stopped it with `stopNode`.
 * The stand-in Codex runs the Projects `codex` names.
 */
const useStack = ({
  codex = ["web"],
  options = {},
  prepare,
}: {
  readonly codex?: readonly ProjectKey[];
  readonly options?: NodeOptions;
  readonly prepare?: (stack: Bare) => Promise<void>;
} = {}) => {
  const held: { nodeStopped: boolean; stack?: Bare } = { nodeStopped: false };
  test.beforeAll(async () => {
    test.setTimeout(180_000);
    held.nodeStopped = false;
    held.stack = await startBareStack(
      { codexDriver: CODEX_DRIVER_SOURCE, ...options },
      codex,
    );
    await prepare?.(held.stack);
  });
  test.afterAll(async () => {
    await held.stack?.front.close();
    if (!held.nodeStopped) await held.stack?.node.stop();
  });
  const stackOf = () => {
    if (held.stack === undefined) throw new Error("The Node did not start.");
    return held.stack;
  };
  const stopNode = async () => {
    held.nodeStopped = true;
    await stackOf().node.stop();
  };
  return { stackOf, stopNode };
};

/** Signs a fresh page in to the stack's Node and opens `path` of the Web Project's Workspace. */
const openSignedIn = async (page: Page, stack: Bare, path = "") => {
  await page.goto(signInUrl(stack, await freshCode(stack)));
  await expect(page.getByTestId("sign-in-return")).toBeVisible();
  await page.goto(workspaceUrl(stack, stack.seeded.web.home, path));
  await whenHydrated(page);
};

const conversation = (page: Page) =>
  page.getByRole("log", { name: "Conversation" });

/** Sends `words` from the composer. */
const send = async (page: Page, words: string) => {
  await composer(page).fill(words);
  await page.getByRole("button", { name: "Send message" }).click();
};

/** Sends `words` and waits for the stand-in's reply to show. */
const sendAndSeeReply = async (page: Page, words: string) => {
  await send(page, words);
  await expect(
    conversation(page).getByRole("article", { name: "You" }).last(),
  ).toContainText(words);
  await expect(conversation(page).getByText(replyTo(words))).toBeVisible({
    timeout: 60_000,
  });
};

/** A first reply, a second, then a reload that shows both turns again. */
const converse = async (page: Page, label: string) => {
  const first = ownWords(`${label}: say hello`);
  const second = ownWords(`${label}: list the files`);
  await sendAndSeeReply(page, first);
  // The reply can arrive before the Node finishes and publishes the turn.
  await expect(
    page.getByRole("button", { exact: true, name: "Stop" }),
  ).toHaveCount(0);
  await sendAndSeeReply(page, second);
  await page.reload();
  await Promise.all(
    [first, replyTo(first), second, replyTo(second)].map(async (words) =>
      expect(
        conversation(page).getByText(words, { exact: true }),
      ).toBeVisible(),
    ),
  );
};

/** `maia doctor --smoke` on the stack's Web Project and the stand-in Codex. */
const smoke = async (stack: Bare) =>
  runCli(stack.node, [
    "--json",
    "doctor",
    "--smoke",
    "--project",
    stack.seeded.web.projectId,
    "--harness",
    EXECUTOR_IDS.codex,
    "--timeout",
    "60s",
  ]);

test.describe(
  "starting a Session and getting replies on a fresh Node",
  { tag: "@flow:session-new" },
  () => {
    const { stackOf } = useStack();

    test("from the Project's page: pick the Project, start, two replies, reload", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await openSignedIn(page, stackOf());
      await openRail(page);
      await projectRow(page, WEB).getByText(WEB, { exact: true }).click();
      await expect(
        page.getByRole("heading", { level: 1, name: WEB }),
      ).toBeVisible();
      await converse(page, "project page");
      expectQuiet(watched);
    });

    test("from the sidebar's New Session: pick the Project, start, two replies, reload", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await openSignedIn(page, stackOf());
      await openRail(page);
      await sidebar(page)
        .getByRole("button", { name: /^New Session/u })
        .click();
      await page
        .getByRole("dialog", { name: "New Session" })
        .getByRole("option", { name: new RegExp(`^${WEB}`, "u") })
        .click();
      await expect(page.getByText(`New Session in ${WEB}`)).toBeVisible();
      await converse(page, "sidebar");
      await expect(page).toHaveURL(/\/s\/(?!new)[^/?]+$/u);
      expectQuiet(watched);
    });

    test("the CLI's smoke starts a throwaway Session on the same Node, gets its reply and archives it", async () => {
      const stack = stackOf();
      const { code, stdout } = await smoke(stack);
      expect(stdout).toContain('"code":"smoke.reply"');
      expect(code, stdout).toBe(0);
    });
  },
);

/** Opens a New Session of the Web Project. */
const openNewSession = async (page: Page, stack: Bare) => {
  await openSignedIn(page, stack, `/p/${stack.seeded.web.projectId}/s/new`);
  await expect(composer(page)).toBeVisible();
};

/**
 * Writes a first message. `held`: the page holds Send back, and the reason
 * shows before any send (`expectReason`); otherwise the person sends it.
 */
const tryToSend = async (page: Page, held: boolean) => {
  await composer(page).fill(ownWords("Start please"));
  const button = page.getByRole("button", { name: "Send message" });
  if (held) {
    await expect(button).toBeDisabled();
    return;
  }
  await button.click();
};

/** The page says why the start failed, in a status or alert line, and shows no reply. */
const expectReason = async (page: Page, reason: string) => {
  await expect(
    page
      .getByRole("alert")
      .or(page.getByRole("status"))
      .filter({ hasText: reason })
      .first(),
  ).toBeVisible({ timeout: 30_000 });
  await expect(conversation(page).getByText(/^Heard: /u)).toHaveCount(0);
};

test.describe(
  "a start that cannot run says why: the Project's folder is gone",
  { tag: "@flow:session-new" },
  () => {
    const { stackOf } = useStack({
      prepare: async ({ seeded }) => {
        await rm(seeded.web.folder, { force: true, recursive: true });
      },
    });
    test("names the missing folder", async ({ page }) => {
      await openNewSession(page, stackOf());
      await tryToSend(page, false);
      await expectReason(
        page,
        "The Project's folder is missing: it was moved or deleted.",
      );
    });
  },
);

test.describe(
  "a start that cannot run says why: no executor or Connection for the Project",
  { tag: "@flow:session-new" },
  () => {
    const { stackOf } = useStack({ codex: [] });
    test("says no executor can run it", async ({ page }) => {
      await openNewSession(page, stackOf());
      await tryToSend(page, true);
      await expectReason(
        page,
        "No account of that executor has signed in on this machine.",
      );
    });
  },
);

test.describe(
  "a start that cannot run says why: the Node has no disk headroom",
  { tag: "@flow:session-new" },
  () => {
    // The Node's own limits, as a person sets them: no disk is ever 100 % free.
    const { stackOf } = useStack({
      options: {
        nodeSettings: [
          "headroom_enabled = true",
          "max_load_per_cpu = 1000",
          "min_disk_free_gib = 0",
          "min_disk_free_percent = 100",
          "min_memory_available_percent = 0",
        ],
      },
    });
    test("says the machine is short of disk", async ({ page }) => {
      await openNewSession(page, stackOf());
      await tryToSend(page, true);
      await expectReason(page, "Host disk headroom refused");
    });
    test("the CLI's smoke fails and says why", async () => {
      const { code, stdout } = await smoke(stackOf());
      expect(code, stdout).toBe(70);
      expect(stdout).toContain("Host disk headroom refused");
    });
  },
);

test.describe(
  "a start that cannot run says why: the Node does not answer",
  { tag: "@flow:session-new" },
  () => {
    const { stackOf, stopNode } = useStack();
    test("says the Node cannot be reached", async ({ page }) => {
      await openNewSession(page, stackOf());
      await stopNode();
      await tryToSend(page, false);
      await expectReason(
        page,
        "The Node did not answer. Check that it is running.",
      );
    });
  },
);
