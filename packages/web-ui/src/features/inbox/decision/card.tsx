/** The risk note: the first line of the rule that asked, and none without one. */
export const riskNoteOf = (reason: string | undefined): string | undefined => {
  const first = reason?.trim().split("\n")[0]?.trim() ?? "";
  return first === "" ? undefined : first;
};

/** The line that says a request still waits on the person: "Waiting for approval". */
export const WaitingLine = ({ text }: { readonly text: string }) => (
  <p className="inbox-waiting">{text}</p>
);

/** The risk note: the first line of the rule that asked, one muted line, and nothing without one. */
export const RiskNote = ({ reason }: { readonly reason?: string }) => {
  const risk = riskNoteOf(reason);
  return risk === undefined ? null : (
    <p className="inbox-risk" data-risk-note="" title={risk}>
      {risk}
    </p>
  );
};

/** The disclosure that says why the person decides: who asks for what, and the rule that asked in full. */
export const WhyAsked = ({
  asked,
  rule,
}: {
  /** Who asks for what: "claude-code asks to run a command." */
  readonly asked: string;
  /** The rule that asked, in full, or why there is none. */
  readonly rule: string;
}) => (
  <details className="inbox-why">
    <summary>Why am I being asked this?</summary>
    <p>{asked}</p>
    <p className="inbox-why-rule">{rule}</p>
  </details>
);
