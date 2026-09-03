import { H2, H3, P } from "@vllnt/ui";

const principles = [
  {
    description:
      "The control node is designed to stay close to your work and bind to loopback by default. Network reachability never replaces authentication.",
    number: "01",
    title: "Local by default",
  },
  {
    description:
      "Tasks, sessions, receipts, and event order belong to one authoritative node. Every interface remains a replaceable projection.",
    number: "02",
    title: "One source of truth",
  },
  {
    description:
      "Protocol, CLI, SDK, and implementation status live in the repository. Planned work stays visibly labeled as planned.",
    number: "03",
    title: "Open and inspectable",
  },
] as const;

export const HomePrinciples = () => (
  <section
    aria-labelledby="principles-title"
    className="home-section scroll-mt-24"
    id="principles"
  >
    <div className="home-section__intro">
      <p className="section-kicker">Principles</p>
      <H2 id="principles-title">Sovereignty starts with clear ownership</H2>
      <P className="max-w-2xl text-muted-foreground">
        Maia keeps authority in one place and lets every product surface speak
        through the same contracts.
      </P>
    </div>
    <ol className="grid gap-y-4 md:grid-cols-3 md:gap-x-4">
      {principles.map((principle) => (
        <li className="principle-card" key={principle.number}>
          <span className="font-mono text-xs text-muted-foreground">
            {principle.number}
          </span>
          <H3 className="text-xl">{principle.title}</H3>
          <P className="text-sm text-muted-foreground">
            {principle.description}
          </P>
        </li>
      ))}
    </ol>
  </section>
);
