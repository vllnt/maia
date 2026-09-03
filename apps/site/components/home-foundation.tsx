import { H2, Link, P } from "@vllnt/ui";

import { FoundationPipeline } from "./foundation-pipeline";

export const HomeFoundation = () => (
  <section
    aria-labelledby="architecture-title"
    className="home-section scroll-mt-24"
    id="architecture"
  >
    <div className="home-section__intro md:grid md:grid-cols-[1fr_1fr] md:items-end md:gap-x-12">
      <div className="flex flex-col gap-y-3">
        <p className="section-kicker">Architecture</p>
        <H2 id="architecture-title">One path from intent to evidence</H2>
      </div>
      <P className="max-w-2xl text-muted-foreground">
        Every product path is node, then versioned protocol, then @maiaos/sdk,
        then the JSON-first CLI, then a qualified scenario. Read the{" "}
        <Link href="/docs/concepts">core concepts</Link> for the ownership
        model.
      </P>
    </div>
    <FoundationPipeline />
  </section>
);
