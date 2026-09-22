import type { Page } from "@playwright/test";

type FixtureBridge = {
  invoke: (
    command: string,
    parameters: { envelope?: { payload?: { method?: string } } },
  ) => Promise<unknown>;
};

/** An inert native-boundary fixture retains one old read until explicit release. */
export const installPortfolioRace = (page: Page) =>
  page.addInitScript(() => {
    const bridge = Reflect.get(window, "__TAURI_INTERNALS__") as FixtureBridge;
    const invoke = bridge.invoke;
    let hold = true;
    bridge.invoke = (command, parameters) => {
      if (
        command !== "terminal_request" ||
        parameters.envelope?.payload?.method !==
          "presentation.project-list.show" ||
        !hold
      )
        return invoke(command, parameters);
      hold = false;
      return new Promise((resolve, reject) => {
        void invoke(command, parameters).then((value) => {
          const response = structuredClone(value) as {
            payload: { result: { resources: { container: { name: string } } } };
          };
          response.payload.result.resources.container.name =
            "Stale old response";
          Reflect.set(window, "__PORTFOLIO_RELEASE__", () => {
            resolve(response);
          });
        }, reject);
      });
    };
  });
