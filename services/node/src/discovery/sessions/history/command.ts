/** The tags of Claude Code's record of a command the person ran, such as `/compact`. */
const COMMAND_TAG =
  /<(command-name|command-message|command-args)>([\s\S]*?)<\/\1>/gu;

/** A record tag inside a tag's value: the text is not one plain record. */
export const NESTED_TAG = /<\/?(command-|local-command-)/u;

/**
 * The command line a Claude Code command record stands for, such as
 * `/compact keep the test plan`; none for text that holds anything besides
 * the record's tags, one tag twice, or a tag inside another.
 */
export const commandLine = (text: string): string | undefined => {
  if (text.replaceAll(COMMAND_TAG, "").trim() !== "") return undefined;
  const found = Array.from(
    text.matchAll(COMMAND_TAG),
    ([, tag = "", value = ""]) => [tag, value.trim()] as const,
  );
  const tags = new Map(found);
  if (
    tags.size !== found.length ||
    found.some(([, value]) => NESTED_TAG.test(value))
  )
    return undefined;
  const name = tags.get("command-name");
  if (name === undefined || name === "") return undefined;
  const line = name.startsWith("/") ? name : `/${name}`;
  const instructions = tags.get("command-args") ?? "";
  return instructions === "" ? line : `${line} ${instructions}`;
};
