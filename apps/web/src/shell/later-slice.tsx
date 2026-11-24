import { EmptyState, Heading } from "@vllnt/ui";

import { TopBar } from "../top-bar";

/**
 * The page of a place a later version builds: the top bar named for the
 * place, over an empty state that says it arrives later. The page's outline
 * is the app (h1, for screen readers), then its place (h2).
 */
export const LaterSlice = ({ place }: { readonly place: string }) => (
  <div className="flex min-w-0 flex-1 flex-col">
    <TopBar crumbs={[{ label: place }]} />
    <main className="min-h-0 flex-1 space-y-4 overflow-auto p-4" id="main">
      <Heading className="sr-only" level={1}>
        Maia
      </Heading>
      <Heading level={2}>{place}</Heading>
      <EmptyState
        description={`${place} is not in this version of the app yet.`}
        title="Arrives in a later version"
      />
    </main>
  </div>
);
