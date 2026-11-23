import { type ComponentProps, isValidElement } from "react";

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { SignOutButton, SignOutControl } from "./sign-out.js";

type ButtonProps = ComponentProps<typeof SignOutButton>;

describe("the Sign out button", () => {
  it("is enabled until a sign-out runs, and disabled while it runs", () => {
    expect(
      renderToStaticMarkup(<SignOutButton onPress={vi.fn()} running={false} />),
    ).toBe('<button type="button">Sign out</button>');
    expect(
      renderToStaticMarkup(<SignOutButton onPress={vi.fn()} running />),
    ).toBe('<button disabled="" type="button">Sign out</button>');
  });
});

/**
 * The props the control gives its button in a first render. The static
 * renderer cannot click, so the control runs inside a probe's render, where
 * its hooks work, and the test presses through the props it returns.
 */
const propsOf = (signOut: () => Promise<void>): ButtonProps => {
  const held: { props?: ButtonProps } = {};
  const Probe = () => {
    const element = SignOutControl({ signOut });
    if (isValidElement<ButtonProps>(element)) held.props = element.props;
    return element;
  };
  renderToStaticMarkup(<Probe />);
  if (held.props === undefined)
    throw new TypeError("The control rendered no button.");
  return held.props;
};

describe("the Sign out control", () => {
  it("starts enabled and runs nothing until it is pressed", () => {
    const signOut = vi.fn(() => Promise.resolve());
    expect(propsOf(signOut).running).toBe(false);
    expect(signOut).not.toHaveBeenCalled();
  });

  it("runs the host's sign-out once for presses made while it runs", async () => {
    const signOut = vi.fn(() => Promise.resolve());
    const { onPress } = propsOf(signOut);
    onPress();
    onPress();
    await vi.waitFor(() => {
      expect(signOut).toHaveBeenCalledTimes(1);
    });
  });
});
