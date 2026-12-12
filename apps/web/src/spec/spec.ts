/**
 * Reads an untrusted UI spec: the protocol decodes it strictly, then the
 * web catalog validates the json-render view of it. The reader accepts a
 * spec whole or refuses it and names the reason.
 */

import type { Spec } from "@json-render/core";
import { type UiSpec, uiSpecSchema } from "@maiaos/protocol";

import { catalog } from "./catalog";

/** A decoded spec and its json-render view, or why the reader refused it. */
export type SpecRead =
  | { readonly _tag: "Read"; readonly spec: UiSpec; readonly view: Spec }
  | { readonly _tag: "Refused"; readonly reason: string };

/** The json-render view of a decoded spec: each element's type, props and children. */
export const viewOf = (spec: UiSpec): Spec => ({
  elements: Object.fromEntries(
    Object.entries(spec.elements).map(([key, element]) => [
      key,
      {
        children: [...element.children],
        props: { ...element.props },
        type: element.type,
      },
    ]),
  ),
  root: spec.root,
});

/** Decodes `input` as a UI spec and checks its view against the web catalog. */
export const readSpec = (input: unknown): SpecRead => {
  const decoded = uiSpecSchema.safeParse(input);
  if (!decoded.success)
    return { _tag: "Refused", reason: String(decoded.error) };
  const view = viewOf(decoded.data);
  const checked = catalog.validate(view);
  return checked.success
    ? { _tag: "Read", spec: decoded.data, view }
    : {
        _tag: "Refused",
        reason: checked.error?.message ?? "The web catalog refused the spec.",
      };
};
