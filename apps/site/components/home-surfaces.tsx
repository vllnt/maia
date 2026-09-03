import { H2, H3, Link, P } from "@vllnt/ui";

import { productSurfaces } from "@/lib/content-catalog";

import { StatusBadge } from "./status-badge";

export const HomeSurfaces = () => (
  <section aria-labelledby="surfaces-title" className="home-section">
    <div className="home-section__intro md:grid md:grid-cols-[1fr_1fr] md:items-end md:gap-x-12">
      <div className="flex flex-col gap-y-3">
        <p className="section-kicker">Product direction</p>
        <H2 id="surfaces-title">Many surfaces. One node.</H2>
      </div>
      <P className="max-w-2xl text-muted-foreground">
        These surfaces are planned projections over the same node, not separate
        backends or sources of truth. Explore their status in the{" "}
        <Link href="/docs/surfaces">product surfaces guide</Link>.
      </P>
    </div>
    <ul className="surface-grid">
      {productSurfaces.map((surface) => (
        <li className="surface-card" key={surface.name}>
          <div className="flex items-start justify-between gap-x-4">
            <H3 className="text-lg">{surface.name}</H3>
            <StatusBadge status={surface.status} />
          </div>
          <P className="text-sm text-muted-foreground">{surface.summary}</P>
        </li>
      ))}
    </ul>
  </section>
);
