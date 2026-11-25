/**
 * The two steps this panel cannot run, each with the request that would let
 * it. Nothing here pretends to work: a person reads what is missing.
 */
export const UnavailableSteps = () => (
  <section aria-labelledby="skills-steps-title" className="skills-steps">
    <h2 id="skills-steps-title">Not available in this panel</h2>
    <ul className="records">
      <li data-state="unavailable">
        <h3 className="skill-name">Sync a new set</h3>
        <p>
          Not on this panel yet. A sync sends the files of a Git commit to the
          Node (skills.sync.preview with an apply change), and a browser cannot
          read a Git commit. It needs the CLI projection of skills sync, which
          is not built yet, or a Node that reads the set itself.
        </p>
      </li>
      <li data-state="unavailable">
        <h3 className="skill-name">Attach a skill to an Agent</h3>
        <p>
          Not on this Node yet. It needs a skills list on the Agent spec
          (SKL-1e).
        </p>
      </li>
    </ul>
  </section>
);
