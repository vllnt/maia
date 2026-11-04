import type { SessionCreateParameters } from "@maiaos/protocol";
import { Option, Schema } from "effect";

import { MANAGER_OWNER_LABEL } from "../../session-guard/index.js";

/**
 * The labels, role and title an adoption gives the Session, as `session.create`
 * does ([D-201](https://maia-os.vllnt.com/en/docs/decisions#d-201)). The preview binds
 * them, so the confirmation commits what a person saw.
 */
export type ManagerAdoption = {
  readonly labels?: Readonly<Record<string, string>>;
  readonly role?: SessionCreateParameters["role"];
  readonly title?: string;
};

/** The fields to bind, in one order: sorted labels keep the digest stable. */
export const managerAdoptionOf = (
  source: ManagerAdoption,
): ManagerAdoption => ({
  ...(source.labels === undefined
    ? {}
    : {
        labels: Object.fromEntries(
          Object.entries(source.labels).sort(([left], [right]) =>
            left < right ? -1 : 1,
          ),
        ),
      }),
  ...(source.role === undefined ? {} : { role: source.role }),
  ...(source.title === undefined ? {} : { title: source.title }),
});

/**
 * An orchestrator with an owner label and no title takes `<project> · <owner>`
 * when the Node creates the Session; the preview shows and binds that title, so the
 * confirmation commits what a person saw.
 */
export const withDefaultManagerTitle = <TAdoption extends ManagerAdoption>(
  adoption: TAdoption,
  managerTitle: (owner: string) => string,
): TAdoption => {
  const owner = adoption.labels?.[MANAGER_OWNER_LABEL];
  return adoption.title !== undefined ||
    adoption.role !== "orchestrator" ||
    owner === undefined
    ? adoption
    : { ...adoption, title: managerTitle(owner) };
};

const requestIdentitySchema = Schema.Struct({
  labels: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  role: Schema.optional(Schema.Literals(["orchestrator", "worker"])),
  title: Schema.optional(Schema.String),
});

/**
 * The manager fields a stored preview kept from its request; a preview
 * stored without them answers with the fields it resolved.
 */
export const storedManagerRequest = (
  requestIdentity: unknown,
  resolved: ManagerAdoption,
): ManagerAdoption =>
  Option.getOrElse(
    Schema.decodeUnknownOption(requestIdentitySchema)(requestIdentity),
    () => resolved,
  );

const labelsOf = (source: ManagerAdoption): string =>
  JSON.stringify(Object.entries(managerAdoptionOf(source).labels ?? {}));

/**
 * Whether a stored request has the same labels, role and title as a retry. It
 * compares the request as sent, never the resolved default, so a renamed
 * Project does not change what an omitted title means, and an omitted title
 * never matches a title a person chose.
 */
export const sameManagerAdoption = (
  stored: ManagerAdoption,
  request: ManagerAdoption,
): boolean =>
  stored.role === request.role &&
  stored.title === request.title &&
  labelsOf(stored) === labelsOf(request);
