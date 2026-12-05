import { parseSessionCommandLine } from "@maiaos/protocol";

/** A message that starts with a command the Session runs: the command's name and the text after it. */
export type CommandLine = { readonly name: string; readonly rest: string };

/**
 * The command a person's message starts with, read as the Node reads it,
 * when it names one of `names` (the Session's declared, non-refused
 * commands); none for any other text, which stays as typed.
 */
export const commandLineOf = (
  text: string,
  names?: ReadonlySet<string>,
): CommandLine | undefined => {
  if (names === undefined || names.size === 0) return undefined;
  const parsed = parseSessionCommandLine(text);
  if (parsed === undefined || !names.has(parsed.name)) return undefined;
  return { name: parsed.name, rest: parsed.arguments ?? "" };
};

/** A command's name as a small mono chip: `/compact`. */
export const CommandChip = ({ name }: { readonly name: string }) => (
  <code className="inline-flex w-fit items-center rounded-[var(--radius-control)] border border-[oklch(var(--shell-divider))] px-1.5 font-mono text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-primary))]">
    /{name}
  </code>
);
