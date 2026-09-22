import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { Effect } from "effect";

import { installPortfolioRace } from "./portfolio-race";
import {
  installPresentationFixture,
  type PresentationFixture,
} from "./presentation-fixture";

const browser = <T>(run: () => Promise<T>) =>
  Effect.tryPromise({ catch: (error) => error, try: run });
const install = (page: Page) =>
  page.addInitScript(() => {
    const calls: string[] = [];
    Reflect.set(window, "__PORTFOLIO_CALLS__", calls);
    const at = "2026-08-21T00:00:00.000Z";
    const container = {
      createdAt: at,
      id: "container_personal",
      name: "Personal",
      revision: "1",
      schemaVersion: "maia.container/v1",
      updatedAt: at,
    };
    const project = { id: "project_notes", name: "Notes", revision: "1" };
    const session = {
      createdAt: at,
      id: "session_notes",
      projectId: project.id,
      revision: "1",
      schemaVersion: 4,
      state: "idle",
      updatedAt: at,
      workspaceId: "workspace_execution",
      workspaceRevision: "1",
    };
    Reflect.set(window, "__TAURI_INTERNALS__", {
      invoke: (
        command: string,
        parameters?: {
          envelope?: {
            messageId: string;
            payload: {
              method: string;
              parameters: {
                afterCursor?: string;
                containerId?: string;
                page?: { afterCursor?: string; containerId?: string };
                projectId?: string;
              };
            };
          };
        },
      ) => {
        if (command === "terminal_cancel") return Promise.resolve(true);
        const request = parameters?.envelope;
        if (command !== "terminal_request" || request === undefined)
          return Promise.reject(new Error("Synthetic unavailable"));
        const method = request.payload.method;
        calls.push(method);
        const mode = Reflect.get(window, "__PORTFOLIO_MODE__");
        const projectMode = Reflect.get(window, "__PROJECT_MODE__");
        if (
          method === "presentation.project-list.show" &&
          ["denied", "offline"].includes(String(projectMode))
        )
          return Promise.reject(
            Object.assign(
              new Error("private Project diagnostic"),
              projectMode === "denied" ? { reason: "request_denied" } : {},
            ),
          );
        if (
          method === "presentation.workspace-directory.show" &&
          mode === "denied"
        )
          return Promise.reject(
            Object.assign(new Error("private native diagnostic"), {
              reason: "request_denied",
            }),
          );
        if (
          method === "presentation.workspace-directory.show" &&
          mode === "offline"
        )
          return Promise.reject(new Error("private offline diagnostic"));
        let result: unknown;
        switch (method) {
          case "presentation.catalog.show":
          case "presentation.workspace-directory.show":
            result = (
              Reflect.get(
                window,
                "__PRESENTATION_FIXTURE__",
              ) as PresentationFixture
            )(method, request.payload.parameters, {
              items:
                mode === "empty"
                  ? []
                  : [
                      container,
                      { ...container, id: "container_work", name: "Work" },
                    ],
            });
            break;
          case "presentation.project-list.show": {
            const parent =
              request.payload.parameters.page?.containerId === "container_work"
                ? { ...container, id: "container_work", name: "Work" }
                : container;
            const selected =
              projectMode === "wrong-parent"
                ? { ...container, id: "container_foreign" }
                : parent;
            const second =
              request.payload.parameters.page?.afterCursor ===
              "cursor_projects_two";
            result = (
              Reflect.get(
                window,
                "__PRESENTATION_FIXTURE__",
              ) as PresentationFixture
            )(method, request.payload.parameters, {
              items: [selected],
              projects:
                projectMode === "empty"
                  ? []
                  : [
                      second
                        ? { ...project, id: "project_second", name: "Second" }
                        : project,
                    ],
            });
            if (projectMode === "paged" && !second)
              Reflect.set(
                (result as { resources: object }).resources,
                "nextCursor",
                "cursor_projects_two",
              );
            if (projectMode === "invalid") result = { forbidden: true, method };
            break;
          }
          case "container.list":
            result = {
              items:
                mode === "empty"
                  ? []
                  : [
                      container,
                      { ...container, id: "container_work", name: "Work" },
                    ],
              method,
            };
            break;
          case "container.show":
            if (projectMode === "paged") {
              const cursors = (Reflect.get(window, "__MEMBERSHIP_CURSORS__") ??
                []) as unknown[];
              cursors.push(request.payload.parameters.afterCursor);
              Reflect.set(window, "__MEMBERSHIP_CURSORS__", cursors);
            }
            result = {
              container:
                request.payload.parameters.containerId === "container_work"
                  ? { ...container, id: "container_work", name: "Work" }
                  : container,
              method,
              projects: [
                request.payload.parameters.afterCursor === "cursor_projects_two"
                  ? { ...project, id: "project_second", name: "Second" }
                  : project,
              ],
            };
            break;
          case "session.list":
            result = {
              items: [
                {
                  ...session,
                  projectId: request.payload.parameters.projectId ?? project.id,
                },
              ],
              method,
            };
            break;
          case "session.show":
            result = { method, session };
            break;
          default:
            return Promise.reject(new Error("Synthetic unavailable"));
        }
        if (
          method === "presentation.workspace-directory.show" &&
          mode === "invalid"
        )
          result = { forbidden: true, items: [], method };
        return Promise.resolve({
          correlationId: request.messageId,
          kind: "response",
          messageId: "response_portfolio",
          payload: { ok: true, result },
          protocolVersion: "maia.protocol/v1alpha1",
        });
      },
    });
  });
["empty", "denied", "offline", "invalid", "wrong-parent"].forEach((mode) => {
  test(`@desktop @desktop-webkit Project list fails safely for ${mode}`, ({
    page,
  }) =>
    Effect.runPromise(
      Effect.gen(function* () {
        yield* installPresentationFixture(page);
        yield* browser(() => install(page));
        yield* browser(() =>
          page.setViewportSize({ height: 1000, width: 1440 }),
        );
        yield* browser(() => page.goto("/"));
        yield* browser(() =>
          page.evaluate((value) => {
            Reflect.set(window, "__PROJECT_MODE__", value);
          }, mode),
        );
        yield* browser(() =>
          page
            .getByRole("button", {
              exact: true,
              name: "Personal · container_personal",
            })
            .click(),
        );
        const text =
          mode === "empty"
            ? "No accessible Projects."
            : `Project list ${mode === "wrong-parent" ? "invalid" : mode}. No execution focus changed.`;
        yield* browser(() =>
          expect(page.getByText(text, { exact: true })).toBeVisible(),
        );
        yield* browser(() =>
          expect(
            page.getByRole("button", {
              exact: true,
              name: "Notes · project_notes",
            }),
          ).toHaveCount(0),
        );
        if (mode !== "empty") {
          yield* browser(() =>
            page.evaluate(() => {
              Reflect.set(window, "__PROJECT_MODE__", "ready");
            }),
          );
          yield* browser(() =>
            page
              .getByRole("button", { exact: true, name: "Retry Projects" })
              .click(),
          );
          yield* browser(() =>
            expect(
              page.getByRole("button", {
                exact: true,
                name: "Notes · project_notes",
              }),
            ).toBeVisible(),
          );
        }
        const calls = yield* browser(() =>
          page.evaluate(
            () => Reflect.get(window, "__PORTFOLIO_CALLS__") as string[],
          ),
        );
        expect(calls).not.toContain("workspace.select");
        expect(calls.some((method) => method.startsWith("voice."))).toBe(false);
        yield* browser(() =>
          expect(
            page.getByText("private Project diagnostic", { exact: false }),
          ).toHaveCount(0),
        );
      }),
    ));
});
test("@desktop @desktop-webkit Project page two retains its used membership cursor", ({
  page,
}) =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* installPresentationFixture(page);
      yield* browser(() => install(page));
      yield* browser(() => page.setViewportSize({ height: 1000, width: 1440 }));
      yield* browser(() => page.goto("/"));
      yield* browser(() =>
        page.evaluate(() => {
          Reflect.set(window, "__PROJECT_MODE__", "paged");
        }),
      );
      yield* browser(() =>
        page
          .getByRole("button", {
            exact: true,
            name: "Personal · container_personal",
          })
          .click(),
      );
      yield* browser(() =>
        page
          .getByRole("button", { exact: true, name: "Next portfolio page" })
          .click(),
      );
      yield* browser(() =>
        page
          .getByRole("button", { exact: true, name: "Second · project_second" })
          .click(),
      );
      yield* browser(() =>
        expect(
          page.getByText("Sessions · project_second", { exact: true }),
        ).toBeVisible(),
      );
      yield* browser(() =>
        expect(
          page.getByRole("button", { exact: true, name: "session_notes" }),
        ).toBeVisible(),
      );
      expect(
        yield* browser(() =>
          page.evaluate(
            () => Reflect.get(window, "__MEMBERSHIP_CURSORS__") as unknown,
          ),
        ),
      ).toEqual(["cursor_projects_two", "cursor_projects_two"]);
    }),
  ));

test("@desktop @desktop-webkit read-only Workspace Project Session portfolio stays local", ({
  page,
}, testInfo) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const errors: string[] = [];
      yield* Effect.sync(() => {
        page.on("pageerror", (error) => {
          errors.push(error.message);
        });
        page.on("console", (message) => {
          if (message.type() === "error") errors.push(message.text());
        });
      });
      yield* installPresentationFixture(page);
      yield* browser(() => install(page));
      yield* browser(() => page.setViewportSize({ height: 1000, width: 1440 }));
      yield* browser(() => page.goto("/"));
      yield* browser(() =>
        page
          .getByRole("button", {
            exact: true,
            name: "Personal · container_personal",
          })
          .click(),
      );
      yield* browser(() =>
        expect(
          page.getByRole("button", {
            exact: true,
            name: "Notes · project_notes",
          }),
        ).toBeVisible(),
      );
      yield* browser(() =>
        page.screenshot({
          fullPage: true,
          path: testInfo.outputPath("project-list.png"),
        }),
      );
      yield* browser(() =>
        page
          .getByRole("button", { exact: true, name: "Notes · project_notes" })
          .click(),
      );
      yield* browser(() =>
        page
          .getByRole("button", { exact: true, name: "session_notes" })
          .click(),
      );
      yield* browser(() =>
        expect(
          page.getByText("Execution Workspace: workspace_execution", {
            exact: true,
          }),
        ).toBeVisible(),
      );
      const calls = yield* browser(() =>
        page.evaluate(
          () => Reflect.get(window, "__PORTFOLIO_CALLS__") as string[],
        ),
      );
      expect(
        calls.filter(
          (method) =>
            method.startsWith("container.") ||
            method.startsWith("session.") ||
            method.startsWith("presentation."),
        ),
      ).toEqual([
        "presentation.catalog.show",
        "presentation.workspace-directory.show",
        "presentation.catalog.show",
        "presentation.project-list.show",
        "container.show",
        "session.list",
        "container.show",
        "container.show",
        "session.show",
        "container.show",
      ]);
      expect(calls).not.toContain("workspace.select");
      expect(calls.some((method) => method.startsWith("voice."))).toBe(false);
      const axe = yield* browser(() =>
        new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze(),
      );
      expect(axe.violations).toEqual([]);
      expect(errors).toEqual([]);
    }),
  ));

test("@desktop @desktop-webkit late A to B to A portfolio callbacks cannot replace current detail", ({
  page,
}) =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* installPresentationFixture(page);
      yield* browser(() => install(page));
      yield* browser(() => installPortfolioRace(page));
      yield* browser(() => page.setViewportSize({ height: 1000, width: 1440 }));
      yield* browser(() => page.goto("/"));
      const personal = page.getByRole("button", {
        exact: true,
        name: "Personal · container_personal",
      });
      const browse = page.getByRole("button", {
        exact: true,
        name: "Browse Workspaces",
      });
      yield* browser(() => personal.click());
      yield* browser(() =>
        expect
          .poll(() =>
            page.evaluate(
              () => typeof Reflect.get(window, "__PORTFOLIO_RELEASE__"),
            ),
          )
          .toBe("function"),
      );
      yield* browser(() => browse.click());
      yield* browser(() =>
        page
          .getByRole("button", { exact: true, name: "Work · container_work" })
          .click(),
      );
      yield* browser(() =>
        expect(
          page.getByText("Work · container_work", { exact: true }),
        ).toBeVisible(),
      );
      yield* browser(() => browse.click());
      yield* browser(() => personal.focus());
      yield* browser(() => page.keyboard.press("Enter"));
      yield* browser(() =>
        expect(
          page.getByRole("button", {
            exact: true,
            name: "Notes · project_notes",
          }),
        ).toBeVisible(),
      );
      yield* browser(() =>
        page.evaluate(() => {
          const release = Reflect.get(
            window,
            "__PORTFOLIO_RELEASE__",
          ) as () => void;
          release();
          return new Promise<number>((resolve) => {
            requestAnimationFrame(resolve);
          });
        }),
      );
      yield* browser(() =>
        expect(
          page.getByText("Personal · container_personal", { exact: true }),
        ).toBeVisible(),
      );
      yield* browser(() =>
        expect(
          page.getByText("Stale old response", { exact: false }),
        ).toHaveCount(0),
      );
    }),
  ));

(
  [
    ["empty", "No accessible Workspaces."],
    ["denied", "Workspace directory denied. No execution focus changed."],
    ["offline", "Workspace directory offline. No execution focus changed."],
    ["invalid", "Workspace directory invalid. No execution focus changed."],
  ] as const
).forEach(([mode, message]) => {
  test(`@desktop @desktop-webkit portfolio ${mode} is truthful without fallback`, ({
    page,
  }) =>
    Effect.runPromise(
      Effect.gen(function* () {
        yield* installPresentationFixture(page);
        yield* browser(() => install(page));
        yield* browser(() =>
          page.addInitScript((value) => {
            Reflect.set(window, "__PORTFOLIO_MODE__", value);
          }, mode),
        );
        yield* browser(() =>
          page.setViewportSize({ height: 1000, width: 1440 }),
        );
        yield* browser(() => page.goto("/"));
        yield* browser(() =>
          expect(page.getByText(message, { exact: true })).toBeVisible(),
        );
        yield* browser(() =>
          expect(
            page.getByRole("button", {
              exact: true,
              name: "Personal · container_personal",
            }),
          ).toHaveCount(0),
        );
        yield* browser(() =>
          expect(
            page.getByText("private native diagnostic", { exact: false }),
          ).toHaveCount(0),
        );
      }),
    ));
});
