import { EmptyState } from "@vllnt/ui";

/** The page of a place a later version builds. */
export const LaterSlice = ({ place }: { readonly place: string }) => (
  <EmptyState
    description={`${place} is not in this version of the app yet.`}
    title="Arrives in a later version"
  />
);
