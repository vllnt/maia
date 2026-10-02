import type { SessionViewState } from "@maiaos/client-core/session-view";
import { Text, View } from "@tamagui/core";

import { Heading, semanticLabelProps } from "../../../ui/atoms";
import { codeLabel } from "../lists";

type SessionDiffResult = NonNullable<SessionViewState["diff"]>;
type DiffFile = SessionDiffResult["files"][number];

const lineCounts = (file: DiffFile) =>
  file.insertions === undefined || file.deletions === undefined
    ? "binary"
    : `+${String(file.insertions)} −${String(file.deletions)}`;

/** One changed file: its path, how it changed and its line counts. */
function FileRow({ file }: { readonly file: DiffFile }) {
  const path =
    file.previousPath === undefined
      ? file.path
      : `${file.previousPath} → ${file.path}`;
  return (
    <View
      alignItems="center"
      backgroundColor="$card"
      borderColor="$border"
      borderRadius="$control"
      borderWidth={1}
      flexDirection="row"
      gap="$space3"
      minHeight="$row"
      paddingHorizontal="$space4"
      role="listitem"
      {...semanticLabelProps(`${path}, ${file.status}, ${lineCounts(file)}`)}
    >
      <Text
        color="$foreground"
        flex={1}
        fontFamily="$mono"
        fontSize="$meta"
        numberOfLines={1}
        userSelect="text"
      >
        {path}
      </Text>
      <Text color="$mutedForeground" fontSize="$meta">
        {codeLabel(file.status.replaceAll("_", " "))}
      </Text>
      <Text color="$mutedForeground" fontFamily="$mono" fontSize="$meta">
        {lineCounts(file)}
      </Text>
    </View>
  );
}

const summary = (diff: SessionDiffResult) =>
  `${diff.branch} · ${String(diff.totalFiles)} files · +${String(diff.insertions)} −${String(diff.deletions)}`;

/**
 * What a coding Session changed against its base (`session diff --stat`):
 * the branch, totals and one row per file. A reading Session has none.
 */
export function ChangesPanel({ state }: { readonly state?: SessionViewState }) {
  const worktree = state?.session?.worktree;
  if (worktree === undefined) return null;
  const { diff, diffError } = state ?? {};
  return (
    <View gap="$space2" role="region" {...semanticLabelProps("Changes")}>
      <View alignItems="center" flexDirection="row" gap="$space2">
        <Heading
          color="$foreground"
          flex={1}
          fontSize="$body"
          fontWeight="600"
          level={4}
        >
          Changes
        </Heading>
        <Text color="$mutedForeground" fontSize="$meta">
          {diff === undefined ? `${worktree.branch} · reading…` : summary(diff)}
        </Text>
      </View>
      {diffError === undefined ? undefined : (
        <Text color="$errorForeground" fontSize="$meta" role="alert">
          {`The last diff read failed (${diffError}); showing the previous one.`}
        </Text>
      )}
      {diff?.files.length === 0 ? (
        <Text color="$mutedForeground" fontSize="$meta">
          No changes against the base yet.
        </Text>
      ) : undefined}
      <View gap="$space2" role="list">
        {diff?.files.map((file) => (
          <FileRow file={file} key={file.path} />
        ))}
      </View>
      {diff !== undefined && diff.totalFiles > diff.files.length ? (
        <Text color="$mutedForeground" fontSize="$meta">
          {`${String(diff.totalFiles - diff.files.length)} more files; run maia session diff for all.`}
        </Text>
      ) : undefined}
    </View>
  );
}
