"use client";

import { type KeyboardEvent, useId, useState } from "react";

import type { HarnessCommands } from "../../../chat-tools";
import { optionIdOf, type Reach } from "../../commands";
import { type MentionSource, useMentionMenu } from "../../multiplayer";

import { type MenuEffects, useCommandMenu } from "./use-menu";

export type MenusInput = MenuEffects & {
  readonly draft: string;
  /** The Session executor's commands, listed after Maia's own; absent lists Maia's alone. */
  readonly harness?: HarnessCommands | undefined;
  readonly mentions?: MentionSource;
  readonly reach: Reach;
};

/** The combobox attributes of the field: the list it controls, the row it highlights, and whether the list shows. */
export type Links = {
  readonly activeId?: string;
  readonly listId?: string;
  readonly open: boolean;
};

type LinksInput = {
  readonly commands: ReturnType<typeof useCommandMenu>;
  readonly commandsId: string;
  readonly mention: ReturnType<typeof useMentionMenu>;
  readonly mentionable: boolean;
  readonly mentionsId: string;
  /** Whether a "/" can open the command menu: a command in reach, or an executor's. */
  readonly openable: boolean;
  readonly showMention: boolean;
};

/** Names the one list the field controls: the mention menu while it shows, else the command menu, else the list that could open. */
const linksOf = ({
  commands,
  commandsId,
  mention,
  mentionable,
  mentionsId,
  openable,
  showMention,
}: LinksInput): Links => {
  const highlighted = commands.items[commands.active];
  if (showMention)
    return {
      ...(mention.active === undefined
        ? {}
        : { activeId: `${mentionsId}-${mention.active.id}` }),
      listId: mentionsId,
      open: true,
    };
  if (highlighted !== undefined)
    return {
      activeId: optionIdOf(commandsId, highlighted),
      listId: commandsId,
      open: true,
    };
  if (openable) return { listId: commandsId, open: false };
  return mentionable ? { listId: mentionsId, open: false } : { open: false };
};

/** The caret the field reports, and the place to put it after a mention filled in. */
const useCaret = () => {
  const [caret, setCaret] = useState<number>();
  const [placeAt, setPlaceAt] = useState<number>();
  return {
    caret,
    place: (at: number) => {
      setCaret(at);
      setPlaceAt(at);
    },
    placeAt,
    report: (at: number) => {
      setCaret(at);
      setPlaceAt(undefined);
    },
  };
};

/** Both menus and the key handler over them; the mention menu waits while the command menu has rows. */
const usePair = (input: MenusInput) => {
  const { draft, mentions, onDraftChange } = input;
  const cursor = useCaret();
  const commands = useCommandMenu(draft, input, input);
  const mention = useMentionMenu({
    caret: cursor.caret ?? draft.length,
    draft,
    onCaret: cursor.place,
    onDraftChange,
    source: mentions,
  });
  const showMention = mention.open && commands.items.length === 0;
  return {
    commands,
    cursor,
    mention,
    onKey: (event: KeyboardEvent<HTMLTextAreaElement>) =>
      commands.onKey(event) || (showMention && mention.onKey(event)),
    showMention,
  };
};

/**
 * The two menus over the field, one at a time: the command menu for a line
 * that starts with "/", and the mention menu for an `@`, `#` or `~` at the
 * caret.
 */
export const useMenus = (input: MenusInput) => {
  const commandsId = useId();
  const mentionsId = useId();
  const { commands, cursor, mention, onKey, showMention } = usePair(input);
  const links = linksOf({
    commands,
    commandsId,
    mention,
    mentionable: input.mentions !== undefined,
    mentionsId,
    openable:
      input.reach.command ||
      input.reach.panel ||
      (input.harness?.entries.length ?? 0) > 0,
    showMention,
  });
  return {
    commands,
    commandsId,
    links,
    mention,
    mentionsId,
    onCaret: cursor.report,
    onKey,
    placeAt: cursor.placeAt,
    showMention,
  };
};
