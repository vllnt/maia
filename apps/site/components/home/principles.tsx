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
      "Protocol, CLI, SDK, and implementation status are versioned together. Public notes separate current evidence from planned work.",
    number: "03",
    title: "Explicit status",
  },
] as const;

export const HomePrinciples = () => (
  <section
    aria-labelledby="principles-title"
    className="home-section scroll-mt-24"
    id="principles"
  >
    <div className="home-section__intro">
      <H2 id="principles-title">
        The node owns state. Clients stay replaceable.
      </H2>
      <P className="max-w-2xl text-muted-foreground">
        Authority has one explicit home; interfaces do not become competing
        sources of truth.
      </P>
    </div>
    <ol className="principle-list">
      {principles.map((principle) => (
        <li className="principle-row" key={principle.number}>
          <span className="principle-row__number">{principle.number}</span>
          <div className="principle-row__content">
            <H3>{principle.title}</H3>
            <P className="text-muted-foreground">{principle.description}</P>
          </div>
        </li>
      ))}
    </ol>
  </section>
);
