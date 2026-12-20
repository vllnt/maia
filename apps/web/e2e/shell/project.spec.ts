import { expect, type Page, test } from "@playwright/test";

import { layFailure, laySession } from "../faked.ts";
import { AGENTS, FIXTURES, PROJECTS, replyTo, ROUTINES } from "../fixture.ts";
import { idOf } from "../seed.ts";

import { expectLayoutHolds } from "./layout.ts";
import {
  composer,
  expectQuiet,
  inProject,
  isMobile,
  openIn,
  openQuestion,
  ownWords,
  projectUrl,
  rightPanel,
  seededOf,
  showPanel,
  urlOf,
  watchPage,
} from "./shell.ts";

/**
 * A Project's page on the seeded Node: the centre holds the Project chat,
 * the right panel's Home tab lists the Project's Sessions in their groups,
 * its Agents and its Routines.
 */
const sessionsOf = (page: Page) =>
  rightPanel(page).getByRole("region", { name: "Sessions" });

/**
 * A Session's row in the Sessions panel, by its whole title: the row's name
 * adds its status, and a title that holds another (or holds `(`) finds that
 * row too when matched as a pattern.
 */
const rowOf = (page: Page, title: string) =>
  sessionsOf(page)
    .getByRole("link")
    .filter({ has: page.getByText(title, { exact: true }) });

const titleOf = (key: (typeof FIXTURES)[number]["key"]) =>
  FIXTURES.find((fixture) => fixture.key === key)?.title ?? key;

const WEB_TITLES = FIXTURES.filter(({ project }) => project === "web").map(
  ({ title }) => title,
);

test.describe(
  "a Project on the seeded Node",
  { tag: "@flow:project-home" },
  () => {
    test("the centre is the Project chat and the right panel opens on Home", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await openIn(page, await projectUrl("web"));
      await expect(
        page.getByRole("heading", { level: 1, name: PROJECTS.web.name }),
      ).toBeVisible();
      await expect(composer(page)).toBeVisible();
      await showPanel(page);
      // Owner decision 17, then the owner's Automation tab and the GitHub tab: Home, Automation, GitHub, Settings.
      await expect(
        rightPanel(page)
          .getByRole("tablist", { name: "Right panel tabs" })
          .getByRole("tab"),
      ).toHaveText(["Home", "Automation", "GitHub", "Settings"]);
      await expect(
        rightPanel(page).getByRole("tab", { exact: true, name: "Home" }),
      ).toHaveAttribute("aria-selected", "true");
      // A narrow panel shows the inactive tabs as icons, never behind "more".
      await expect(
        rightPanel(page).getByRole("button", { name: /more tabs$/u }),
      ).toHaveCount(0);
      await expect(
        rightPanel(page).getByRole("tab", { exact: true, name: "Automation" }),
      ).toBeVisible();
      await expect(
        rightPanel(page).getByRole("tab", { exact: true, name: "Settings" }),
      ).toBeVisible();
      await expectLayoutHolds(page);
      expectQuiet(watched);
    });

    test("Home lists every seeded Session of the Project once", async ({
      page,
    }) => {
      await openIn(page, await projectUrl("web"));
      await showPanel(page);
      await expect(sessionsOf(page)).toBeVisible();
      await Promise.all(
        WEB_TITLES.map(async (title) => {
          await expect(rowOf(page, title), title).toHaveCount(1);
        }),
      );
      // The Docs Project's Sessions belong to its own page.
      await expect(rowOf(page, titleOf("question"))).toHaveCount(0);
    });

    test("a status group folds and opens from its heading, by mouse or keyboard, and this browser remembers it", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await openIn(page, await projectUrl("web"));
      await showPanel(page);
      const group = (name: string) =>
        sessionsOf(page).getByRole("region", { exact: true, name });
      const heading = (name: string) =>
        group(name).getByRole("button", {
          name: new RegExp(`^${name} \\d+$`, "u"),
        });
      // Every group starts open, Needs you included.
      await expect(heading("NEEDS YOU")).toHaveAttribute(
        "aria-expanded",
        "true",
      );
      await expect(heading("READY")).toHaveAttribute("aria-expanded", "true");
      const ready = await group("READY").getByRole("link").count();
      expect(ready).toBeGreaterThan(0);
      // The keyboard folds READY: its rows go, its heading and count stay.
      await heading("READY").focus();
      await page.keyboard.press("Enter");
      await expect(heading("READY")).toHaveAttribute("aria-expanded", "false");
      await expect(heading("READY")).toContainText(String(ready));
      await expect(group("READY").getByRole("link")).toHaveCount(0);
      await expect(group("NEEDS YOU").getByRole("link")).not.toHaveCount(0);
      // A reload keeps the fold: this browser stores it, not the Node.
      await page.reload();
      await showPanel(page);
      await expect(heading("READY")).toHaveAttribute("aria-expanded", "false");
      await expect(group("READY").getByRole("link")).toHaveCount(0);
      await expect(heading("NEEDS YOU")).toHaveAttribute(
        "aria-expanded",
        "true",
      );
      // A press opens it again.
      await heading("READY").click();
      await expect(heading("READY")).toHaveAttribute("aria-expanded", "true");
      await expect(group("READY").getByRole("link")).toHaveCount(ready);
      await expectLayoutHolds(page);
      expectQuiet(watched);
    });

    test("each row's status line says where the Session stands", async ({
      page,
    }) => {
      await openIn(page, await projectUrl("web"));
      await showPanel(page);
      await expect(rowOf(page, titleOf("broken"))).toContainText(
        /The stand-in failed the turn\.|Failed/u,
      );
      // An idle Session's line is the newest line the Node holds for it: the stand-in's reply.
      await expect(rowOf(page, titleOf("review"))).toContainText(
        replyTo("Review the pull request"),
      );
    });

    test(
      "a Session the Node turned away keeps its whole line on hover",
      { tag: "@flow:session-failed" },
      async ({ page }) => {
        const busy = "Failed: the Node was busy";
        const words = "The local Maia node is saturated.";
        await layFailure(page, idOf(await seededOf(), "broken"), {
          code: "saturated",
          message: words,
        });
        await openIn(page, await projectUrl("web"));
        // The Needs you list says why at every width, in red for a failure.
        const waiting = page
          .getByRole("region", { name: /^Needs you/u })
          .getByRole("listitem")
          .filter({ hasText: titleOf("broken") });
        await expect(waiting.getByText(busy)).toHaveAttribute(
          "title",
          `${busy}\n${words}`,
        );
        await expect(waiting.getByText(busy)).toHaveClass(/--destructive/u);
        await showPanel(page);
        await expect(
          rowOf(page, titleOf("broken")).getByText(busy),
        ).toHaveAttribute("title", `${busy}\n${words}`);
        await expectLayoutHolds(page);
      },
    );

    test(
      "a Session the Node recovers reads Recovering, and needs you once the Node stopped retrying",
      { tag: "@flow:session-failed" },
      async ({ page }) => {
        const watched = watchPage(page);
        const review = idOf(await seededOf(), "review");
        const recovering = { state: "recovering", status: "starting" };
        await laySession(page, review, recovering);
        await openIn(page, await projectUrl("web"));
        await showPanel(page);
        await expect(rowOf(page, titleOf("review"))).toContainText(
          "Recovering",
        );
        await expectLayoutHolds(page);
        await page.unrouteAll({ behavior: "ignoreErrors" });
        const reason = "Resuming stopped after 4 tries.";
        await laySession(page, review, {
          ...recovering,
          recovery: { code: "recovery_exhausted", message: reason },
        });
        await page.reload();
        const waiting = page
          .getByRole("region", { name: /^Needs you/u })
          .getByRole("listitem")
          .filter({ hasText: titleOf("review") });
        const line = waiting.getByText("Recovery stopped", { exact: true });
        await expect(line).toHaveAttribute(
          "title",
          `Recovery stopped\n${reason}`,
        );
        await expect(line).toHaveClass(/--destructive/u);
        await expectLayoutHolds(page);
        expectQuiet(watched);
      },
    );

    test(
      "the Project page says why a Session waits on the person, and one press opens it to answer",
      { tag: "@flow:session-question" },
      async ({ page }) => {
        const watched = watchPage(page);
        await openQuestion();
        await openIn(page, await projectUrl("docs"));
        const waiting = page
          .getByRole("region", { name: /^Needs you/u })
          .getByRole("listitem")
          .filter({ hasText: titleOf("question") });
        const reason = waiting.getByText("Asked you a question", {
          exact: true,
        });
        await expect(reason).toBeVisible();
        await expect(reason).toHaveClass(/--warning/u);
        await waiting.getByRole("link").or(waiting.getByRole("button")).click();
        await expect(page).toHaveURL(
          new RegExp(`/s/${idOf(await seededOf(), "question")}`, "u"),
        );
        await expect(
          page.getByText("Ship the docs today?").first(),
        ).toBeVisible();
        expectQuiet(watched);
      },
    );

    test(
      "a Session that asks a person sits under NEEDS YOU",
      { tag: "@flow:session-question" },
      async ({ page }) => {
        await openQuestion();
        await openIn(page, await projectUrl("docs"));
        await showPanel(page);
        const needsYou = sessionsOf(page).getByRole("region", {
          name: /NEEDS YOU/u,
        });
        await expect(
          needsYou.getByRole("link", {
            name: new RegExp(titleOf("question"), "u"),
          }),
        ).toContainText("Ship the docs today?");
      },
    );

    test("the Automation tab lists the Project's seeded Agents and Routines, and Home no longer does", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await openIn(page, await projectUrl("web"));
      await showPanel(page);
      const panel = rightPanel(page).getByRole("tabpanel");
      await expect(sessionsOf(page)).toBeVisible();
      await expect(panel.getByRole("region", { name: "Agents" })).toHaveCount(
        0,
      );
      await expect(panel.getByRole("region", { name: "Routines" })).toHaveCount(
        0,
      );
      await openAutomation(page);
      await expect(page).toHaveURL(/\?panel=automation$/u);
      const agents = panel.getByRole("region", { name: "Agents" });
      const routines = panel.getByRole("region", { name: "Routines" });
      await expect(agents.getByText(AGENTS.reviewer.name)).toBeVisible();
      await expect(agents.getByText(AGENTS.triager.name)).toBeVisible();
      await expect(routines.getByText(ROUTINES.triage.name)).toBeVisible();
      await expect(routines.getByText(ROUTINES.digest.name)).toBeVisible();
      // The address keeps the tab: a reload opens Automation again.
      await page.reload();
      await showPanel(page);
      await expect(
        rightPanel(page).getByRole("tab", { name: /Automation/u }),
      ).toHaveAttribute("aria-selected", "true");
      await expect(
        rightPanel(page)
          .getByRole("tabpanel")
          .getByRole("region", { name: "Agents" })
          .getByText(AGENTS.reviewer.name),
      ).toBeVisible();
      expectQuiet(watched);
    });

    test(
      "the Settings tab keeps the chat's draft",
      { tag: "@flow:project-settings" },
      async ({ page }) => {
        await openIn(page, await projectUrl("web"));
        const message = composer(page);
        await message.fill("A draft that survives the tab switch");
        await showPanel(page);
        await rightPanel(page)
          .getByRole("tab", { name: /Settings/u })
          .click();
        await expect(
          rightPanel(page).getByRole("tab", { name: /Settings/u }),
        ).toHaveAttribute("aria-selected", "true");
        if (isMobile(page) || (page.viewportSize()?.width ?? 0) < 1100)
          await page.keyboard.press("Escape");
        await expect(message).toHaveValue(
          "A draft that survives the tab switch",
        );
      },
    );

    test("a Session row opens the Session and its back link returns to the Project", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const seeded = await seededOf();
      await openIn(page, await projectUrl("web"));
      await showPanel(page);
      await rowOf(page, titleOf("review")).click();
      await expect(page).toHaveURL(
        await projectUrl("web", `/s/${idOf(seeded, "review")}`),
      );
      await page
        .getByRole("link", {
          name: new RegExp(`^Back to .*${PROJECTS.web.name}`, "u"),
        })
        .click();
      await expect(page).toHaveURL(await projectUrl("web"));
      expectQuiet(watched);
    });

    test("a Project the Node holds no Session for says how to start one", async ({
      page,
    }) => {
      const { containers } = await seededOf();
      await openIn(
        page,
        await urlOf(`/w/${containers.team}/p/${containers.teamProject}`),
      );
      await showPanel(page);
      await expect(sessionsOf(page)).toContainText(
        "No Sessions yet. Describe a task to start one.",
      );
      await openAutomation(page);
      const panel = rightPanel(page).getByRole("tabpanel");
      await expect(panel.getByRole("region", { name: "Agents" })).toContainText(
        "No Agents in this Project yet.",
      );
      const routines = panel.getByRole("region", { name: "Routines" });
      await expect(routines).toContainText("No Routines yet.");
      // The empty state offers the form, as the heading does.
      await expect(
        routines.getByRole("link", { name: "New Routine" }),
      ).toHaveCount(2);
      await expectLayoutHolds(page);
    });
  },
);

/** The Project's Routines on its Home, in the right panel. */
const homeRoutinesOf = (page: Page) =>
  rightPanel(page)
    .getByRole("tabpanel")
    .getByRole("region", { name: "Routines" });

/** Shows the right panel's Automation tab, which holds the Agents and the Routines. */
const openAutomation = async (page: Page) => {
  await rightPanel(page)
    .getByRole("tab", { name: /Automation/u })
    .click();
};

test.describe(
  "a Project's Routines live on its Automation tab",
  { tag: "@flow:routine-create" },
  () => {
    test("New Routine on Automation previews, confirms and opens the new Routine under its Project, then Automation lists it", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const { projects } = await seededOf();
      // One Routine per viewport: the run shares one Node.
      const name = ownWords("Weekday check");
      await openIn(page, await projectUrl("web"));
      await showPanel(page);
      await openAutomation(page);
      await homeRoutinesOf(page)
        .getByRole("link", { name: "New Routine" })
        .first()
        .click();
      await expect(page).toHaveURL(/\?panel=automation&new=1$/u);
      const form = page.getByRole("form", { name: "New Routine" });
      await expect(form.getByLabel("Project")).toHaveValue(projects.web);
      await form.getByLabel("Name").fill(name);
      await form.getByLabel("Prompt").fill("Check the open pull requests.");
      await expect(page.getByTestId("routine-schedule-words")).toContainText(
        "Every weekday at 09:00",
      );
      await form.getByText("More").click();
      await form
        .getByLabel("Create it paused: it fires after you resume it")
        .check();
      await form.getByRole("button", { name: "Create Routine…" }).click();
      const review = page.getByRole("alertdialog");
      await expect(review).toContainText(`Create ${name}?`);
      await expect(review).toContainText("Next fires:");
      await review.getByRole("button", { name: "Create Routine" }).click();
      await expect(page).toHaveURL(
        new RegExp(`/p/${projects.web}/routines/[^/?]+\\?receipt=`, "u"),
      );
      await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
      await expect(
        page.getByRole("status").filter({ hasText: "Created. Receipt" }),
      ).toBeVisible();
      await openIn(page, await projectUrl("web"));
      await showPanel(page);
      await openAutomation(page);
      const routines = homeRoutinesOf(page);
      await expect(
        routines.getByRole("heading", { name: /^Routines \d+$/u }),
      ).toBeVisible();
      // Automation shows the first 5; each viewport adds one Routine, so a later run
      // opens the rest. The list may read again after the first look, so open
      // it whenever it folds, until the new Routine shows.
      const showAll = routines.getByRole("button", { name: /^Show all \d+$/u });
      await expect(async () => {
        if ((await showAll.count()) > 0) await showAll.click();
        await expect(routines.getByText(name)).toBeVisible({ timeout: 2000 });
      }).toPass({ timeout: 15_000 });
      await expectLayoutHolds(page);
      expectQuiet(watched);
    });

    test("a New Routine address opened directly shows the form once the page connects, with no error", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const { projects } = await seededOf();
      // The form mounts before the page connects; connecting must not break it.
      await openIn(page, `${await projectUrl("web")}?new=1`);
      const form = page.getByRole("form", { name: "New Routine" });
      await expect(form.getByLabel("Project")).toHaveValue(projects.web);
      await form.getByLabel("Name").fill("Direct open");
      await expect(form.getByLabel("Name")).toHaveValue("Direct open");
      expectQuiet(watched);
    });

    test("a Project's Routines address opens its Automation tab, and a Routine under the wrong Project moves to its own", async ({
      page,
    }) => {
      const { projects, routines } = await seededOf();
      await openIn(page, await projectUrl("web", "/routines"));
      await expect(page).toHaveURL(
        `${await projectUrl("web")}?panel=automation#routines`,
      );
      // An address that names a tab opens the panel by itself once the dock
      // reads its layout, a paint later: a click raced that and lost.
      await expect(rightPanel(page)).toBeVisible();
      await expect(
        rightPanel(page).getByRole("tab", { exact: true, name: "Automation" }),
      ).toHaveAttribute("aria-selected", "true");
      await expect(
        homeRoutinesOf(page).getByText(ROUTINES.triage.name),
      ).toBeVisible();
      // The Web Project's Routine, opened under the Docs Project.
      await openIn(
        page,
        await inProject(
          "web",
          `/p/${projects.docs}/routines/${routines.triage}`,
        ),
      );
      await expect(page).toHaveURL(
        await projectUrl("web", `/routines/${routines.triage}`),
      );
      await expect(
        page.getByRole("heading", { level: 1, name: ROUTINES.triage.name }),
      ).toBeVisible();
    });
  },
);
