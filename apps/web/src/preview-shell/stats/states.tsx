import { Block } from "../settings";
import { EmptyState, LoadingState } from "../settings/states";

import type { StatsGap } from "./model";

/**
 * A level the Node gives no figures for: what is missing, said plainly. It
 * keeps the block's frame, so nothing jumps when the read arrives.
 */
export const StatsEmpty = ({ gap }: { readonly gap: StatsGap }) => (
  <Block title="Usage">
    <EmptyState title={gap.title}>{gap.body}</EmptyState>
  </Block>
);

/** The usage panel while its reads run: the outlines of the tiles and a table. */
export const StatsLoading = () => (
  <LoadingState blocks={2} label="Reading usage from the Node" rows={3} />
);
