import { Effect, Option, Schema } from "effect";

import { bridgeClientError } from "../transport/index.js";

/** One command of the page's command table, as a native menu item shows it: its id, its label and its keys (`["Mod", "K"]`). */
export type ShellMenuCommand = {
  readonly id: string;
  readonly keys: readonly string[];
  readonly label: string;
};

/** The page's commands per native menu, in the order each menu shows them. */
export type ShellMenus = {
  /** About and Settings, at the top of the app menu. */
  readonly app: readonly ShellMenuCommand[];
  readonly file: readonly ShellMenuCommand[];
  readonly go: readonly ShellMenuCommand[];
  /** Above the shell's own docs link. */
  readonly help: readonly ShellMenuCommand[];
  readonly view: readonly ShellMenuCommand[];
};

/** The shell's menu command, as the host's `invoke` offers it. */
export type ShellMenuInvoke = (
  command: "shell_menu_bind",
  parameters: { readonly clicks: unknown; readonly menus: ShellMenus },
) => Promise<unknown>;

/** Opens the channel the shell sends each click on. */
export type ShellMenuChannelOpener = (
  onEvent: (event: unknown) => void,
) => unknown;

/** The host's command call and channel opener. */
export type ShellMenuBridge = {
  readonly invoke: ShellMenuInvoke;
  readonly openChannel: ShellMenuChannelOpener;
};

/** A click as the shell sends it: the id of the command a person picked. */
const decodeClick = Schema.decodeUnknownOption(
  Schema.Struct({
    command: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,39}$/u)),
  }),
);

/**
 * Binds the shell's native menu bar to the page's commands, through
 * `shell_menu_bind`: the shell shows `menus` (labels and shortcuts read from
 * the page's command table) and calls `onCommand` with a command's id each
 * time a person picks it. A later bind replaces the commands. The page
 * ignores a click that names no command id. A shell without the command, or
 * one that denied this window or the commands, rejects.
 *
 * @param bridge - The host's command call and channel opener.
 * @param menus - The commands each menu shows.
 * @param onCommand - Runs a picked command by its id.
 * @returns Resolves once the shell shows the commands.
 * @example
 * await bindShellMenu({ invoke, openChannel }, menus, (id) => run(id));
 */
export const bindShellMenu = (
  { invoke, openChannel }: ShellMenuBridge,
  menus: ShellMenus,
  onCommand: (id: string) => void,
): Promise<void> =>
  Effect.runPromise(
    Effect.tryPromise({
      catch: bridgeClientError,
      try: () =>
        invoke("shell_menu_bind", {
          clicks: openChannel((event) => {
            Option.map(decodeClick(event), ({ command }) => {
              onCommand(command);
            });
          }),
          menus,
        }),
    }).pipe(Effect.asVoid),
  );
