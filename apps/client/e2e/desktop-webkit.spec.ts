import { expect, type Page, test } from "@playwright/test";

const installTauriCompatibilityBridge = async (page: Page): Promise<void> => {
  await page.addInitScript(() => {
    const methods: string[] = [];
    Reflect.set(window, "__MAIA_BRIDGE_METHODS__", methods);
    Reflect.set(window, "__TAURI_INTERNALS__", {
      invoke: (
        command: string,
        parameters: { envelope?: Record<string, unknown> },
      ) => {
        if (command === "terminal_cancel") return Promise.resolve(false);
        const envelope = parameters.envelope ?? {};
        const payload = envelope.payload as undefined | { method?: string };
        const method = payload?.method ?? "unknown";
        methods.push(method);
        return Promise.resolve({
          correlationId: envelope.messageId,
          kind: "response",
          messageId: `webkit_${String(methods.length)}`,
          payload: {
            ok: true,
            result: { items: [], method: "terminal.list" },
          },
          protocolVersion: envelope.protocolVersion,
        });
      },
    });
  });
};

test("@desktop-webkit exported WebKit renderer executes the accepted bridge without traced Effect failure", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await installTauriCompatibilityBridge(page);
  await page.goto("/");

  await expect(
    page.getByText(
      "Attach the latest terminal or create one on the running Maia node.",
    ),
  ).toBeVisible();
  await page.getByRole("button", { name: "Advanced" }).click();
  await page
    .getByRole("textbox", { name: "Maia workspace ID" })
    .fill("workspace-1");
  await page.getByRole("button", { name: "Attach latest" }).click();
  await expect(
    page.getByText("No live terminal exists in that workspace."),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => Reflect.get(window, "__MAIA_BRIDGE_METHODS__") as unknown,
    ),
  ).toEqual(["terminal.list"]);
  expect(pageErrors).toEqual([]);
});
