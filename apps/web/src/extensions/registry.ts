import board from "@maiaos/extensions/maia/board/extension.json";
import boardView from "@maiaos/extensions/maia/board/views/board.json";
import type { UiSpec } from "@maiaos/protocol";

import { readSpec } from "../spec";

/** An extension's manifest, `extension.json`: its id, title and the views it declares, by path. */
export type ExtensionManifest = {
  readonly id: string;
  readonly title: string;
  readonly views: readonly string[];
};

/** One extension the shell holds: its manifest's id and title, and each view it declares, by path. */
export type ShellExtension = {
  readonly id: string;
  readonly title: string;
  readonly views: Readonly<Record<string, unknown>>;
};

/**
 * An extension as its manifest declares it: each declared view that its
 * files hold. A file the manifest does not declare never reaches the
 * shell.
 */
export const extensionOf = (
  manifest: ExtensionManifest,
  files: Readonly<Record<string, unknown>>,
): ShellExtension => ({
  id: manifest.id,
  title: manifest.title,
  views: Object.fromEntries(
    manifest.views.flatMap((path) =>
      Object.hasOwn(files, path) ? [[path, files[path]]] : [],
    ),
  ),
});

/** The Board extension: the Tasks rail row and page show while active. */
export const BOARD_EXTENSION = board.id;

/**
 * Every extension the shell holds, listed statically: nothing loads at
 * runtime. An extension's folder under `extensions/` and its line here
 * come together; the registry test checks that they do.
 */
export const SHELL_EXTENSIONS: readonly ShellExtension[] = [
  extensionOf(board, { "views/board.json": boardView }),
];

/** The extensions the shell turns off: none today. */
export const DISABLED_EXTENSIONS: readonly string[] = [];

/** The active extensions: the registry, less each one `disabled` names. */
export const activeExtensions = (
  registry: readonly ShellExtension[],
  disabled: readonly string[],
): readonly ShellExtension[] =>
  registry.filter(({ id }) => !disabled.includes(id));

/** One lane of the Tasks board, as a spec names it. */
export type BoardLane = Extract<
  UiSpec["elements"][string],
  { readonly type: "TaskLane" }
>["props"]["lane"];

/** A page view's lanes, in order, when its root is a Tasks board; none for any other view. */
export const pageLanesOf = (spec: UiSpec): readonly BoardLane[] | undefined => {
  const root = spec.elements[spec.root];
  if (spec.slot !== "navigation.page" || root?.type !== "TaskBoard")
    return undefined;
  return root.children.flatMap((key) => {
    const child = spec.elements[key];
    return child?.type === "TaskLane" ? [child.props.lane] : [];
  });
};

/**
 * The Tasks page's lanes: those of the first page view with a Tasks board
 * root that an active extension declares and the spec reader accepts. None
 * when no active extension declares one, so the page does not show.
 */
export const boardLanesOf = (
  extensions: readonly ShellExtension[],
): readonly BoardLane[] | undefined =>
  extensions
    .flatMap(({ views }) => Object.values(views))
    .map((view) => readSpec(view))
    .flatMap((read) => (read._tag === "Read" ? [pageLanesOf(read.spec)] : []))
    .find((lanes) => lanes !== undefined);
