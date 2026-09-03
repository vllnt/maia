const projectedSurfaces = [
  { name: "CLI", status: "planned" },
  { name: "Agent", status: "planned" },
  { name: "Desktop", status: "planned" },
  { name: "Voice", status: "planned" },
] as const;

export const HomeSystemMap = () => (
  <figure aria-labelledby="system-map-caption" className="system-map">
    <div className="system-map__frame">
      <div className="system-map__toolbar">
        <span className="system-map__signal" />
        <span>maia-os / pre-release</span>
        <span className="ml-auto">local authority</span>
      </div>
      <div className="system-map__canvas">
        <div aria-hidden="true" className="system-map__orbit" />
        <div className="system-map__core">
          <span className="system-map__label">Control node</span>
          <strong>One brain</strong>
          <span>state · policy · receipts</span>
        </div>
        <ul aria-label="Projected surfaces" className="system-map__surfaces">
          {projectedSurfaces.map((surface) => (
            <li className="system-map__surface" key={surface.name}>
              <strong>{surface.name}</strong>
              <span>{surface.status}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="system-map__footer">
        <span>versioned protocol</span>
        <span>replaceable clients</span>
      </div>
    </div>
    <figcaption className="sr-only" id="system-map-caption">
      One authoritative Maia control node projects the same versioned protocol
      to CLI, Agent, Desktop, and Voice surfaces. Each surface retains an
      explicit pre-release status.
    </figcaption>
  </figure>
);
