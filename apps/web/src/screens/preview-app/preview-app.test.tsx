import { describe, expect, it } from "vitest";

import { NotFoundPanel } from "../../preview-shell/frame-pages";
import { ShellRedirect } from "../../preview-shell/navigation";

import { rootScreenOf } from "./preview-app";

describe("the root page", () => {
  it("opens /preview from /, carrying the address's query and fragment", () => {
    const screen = rootScreenOf("/");
    expect(screen.type).toBe(ShellRedirect);
    expect(screen.props).toEqual({ carry: true, href: "/preview" });
  });

  it("shows the not-found panel for a path outside the shell's tree", () => {
    const screen = rootScreenOf("/nope");
    expect(screen.type).toBe(NotFoundPanel);
    expect(screen.props).toEqual({ homeHref: "/preview" });
  });
});
