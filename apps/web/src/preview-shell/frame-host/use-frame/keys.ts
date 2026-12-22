import { keyBindingsOf } from "../../frame";
import { COMMANDS } from "../../topbar";

/** The frame's key map, read from the one command table the menus and the shortcut sheet read. */
export const FRAME_KEYS = keyBindingsOf(COMMANDS);
