import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { type Permission, usePermission } from "./use-permission.js";

/** Renders the hook once and returns the handle it gave that render. */
const rendered = () => {
  const held: { permission?: Permission } = {};
  const Probe = () => {
    held.permission = usePermission();
    return <p>{held.permission.value}</p>;
  };
  return { html: renderToStaticMarkup(<Probe />), permission: held.permission };
};

describe("the permission hook", () => {
  it("starts as unsupported, so a page that renders before the browser answers shows nothing", () => {
    expect(rendered().html).toBe("<p>unsupported</p>");
  });

  it("gives one stable way to turn notifications on", () => {
    const { permission } = rendered();
    expect(typeof permission?.turnOn).toBe("function");
    expect(() => {
      permission?.turnOn();
    }).not.toThrow();
  });
});
