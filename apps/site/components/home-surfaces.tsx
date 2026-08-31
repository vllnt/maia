import { H2, P } from "@vllnt/ui";

import { productSurfaces } from "@/lib/content-catalog";

import { StatusBadge } from "./status-badge";

export const HomeSurfaces = () => (
  <section className="flex flex-col gap-y-6">
    <H2>Surfaces over one node</H2>
    <P>
      These names organize client navigation. They are not independent backends,
      harnesses, or sources of truth.
    </P>
    <dl className="divide-y divide-border border-y border-border">
      {productSurfaces.map((surface) => (
        <div
          className="grid gap-y-2 py-4 md:grid-cols-[12rem_1fr_auto] md:items-baseline md:gap-x-6"
          key={surface.name}
        >
          <dt className="font-semibold">{surface.name}</dt>
          <dd className="text-sm leading-relaxed text-muted-foreground">
            {surface.summary}
          </dd>
          <dd className="md:justify-self-end">
            <StatusBadge status={surface.status} />
          </dd>
        </div>
      ))}
    </dl>
  </section>
);
