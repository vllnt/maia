import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MachineLive, MachinesLive, MachinesWidgetLive } from "./live";

/*
 * The Settings › Machines routes render these screens with no connection
 * around them. Each one mounts its own, so the render shows nothing until
 * the page connects instead of throwing "Render the Maia app inside
 * <HostProvider>" into the section's error page.
 */
describe("the Machines screens outside any provider", () => {
  it.each([
    ["Settings › Machines", <MachinesLive key="list" />],
    ["one machine's page", <MachineLive id="this-machine" key="one" />],
    ["the Machines widget", <MachinesWidgetLive key="widget" />],
  ])("%s renders without a provider around it", (_name, screen) => {
    expect(renderToStaticMarkup(screen)).toBe("");
  });
});
