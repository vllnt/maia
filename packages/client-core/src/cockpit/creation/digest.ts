import type { CreationPreview } from "./model.js";

const utf8 = new TextEncoder();

const FNV_PRIME = 16_777_619;

const FNV_OFFSET = 2_166_136_261;

const FNV_SECOND_OFFSET = 3_421_674_724;

/** Two FNV-1a lanes in hex; binds a confirmation, grants no authority. */
export const previewDigest = (text: string): string => {
  const [high, low] = [...utf8.encode(text)].reduce<readonly [number, number]>(
    ([upper, lower], byte) => [
      Math.imul(upper ^ byte, FNV_PRIME) >>> 0,
      Math.imul(lower ^ byte, FNV_PRIME) >>> 0,
    ],
    [FNV_OFFSET, FNV_SECOND_OFFSET],
  );
  return `${high.toString(16).padStart(8, "0")}${low.toString(16).padStart(8, "0")}`;
};

export const canonical = (preview: Omit<CreationPreview, "digest">): string =>
  JSON.stringify([
    preview.previewId,
    preview.dispatch,
    preview.projectId,
    preview.workspaceId,
    preview.workspaceName,
    preview.executor,
    preview.connection?.connectionId ?? "",
    preview.model ?? "",
    preview.baseRef ?? "",
    preview.expiresAt,
    preview.items.map((item) => [item.index, item.task ?? "", item.commands]),
  ]);

export const signed = (
  unsigned: Omit<CreationPreview, "digest">,
): CreationPreview => ({
  ...unsigned,
  digest: previewDigest(canonical(unsigned)),
});
