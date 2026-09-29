import type { Page } from "@playwright/test";

type FixtureBridge = {
  invoke: (
    command: string,
    parameters: { envelope?: { payload?: { method?: string } } },
  ) => Promise<unknown>;
};

type SessionResponse = {
  payload: {
    result: {
      resources: { items: { id: string }[] };
      spec: { elements: Record<string, { props: { sessionId: string } }> };
    };
  };
};
/** An old Session page crosses parent replacement; native cancellation stays inert. */
export const installSessionRace = (page: Page) =>
  page.addInitScript(() => {
    const bridge = Reflect.get(window, "__TAURI_INTERNALS__") as FixtureBridge;
    const invoke = bridge.invoke;
    let hold = true;
    bridge.invoke = (command, parameters) => {
      if (
        command !== "terminal_request" ||
        parameters.envelope?.payload?.method !==
          "presentation.session-list.show" ||
        !hold
      )
        return invoke(command, parameters);
      hold = false;
      return new Promise((resolve, reject) => {
        void invoke(command, parameters).then((value) => {
          const response = structuredClone(value) as SessionResponse;
          const item = response.payload.result.resources.items[0];
          const reference = response.payload.result.spec.elements.session_0;
          if (item && reference) {
            item.id = "session_stale";
            reference.props.sessionId = "session_stale";
          }
          Reflect.set(window, "__SESSION_RELEASE__", () => {
            resolve(response);
          });
        }, reject);
      });
    };
  });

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
