import { generateKeyPairSync, type KeyObject, sign } from "node:crypto";

/**
 * The DER that a test needs to issue ECDSA certificates: one authority and one
 * server certificate it signs. `node:crypto` signs and exports keys but issues
 * no certificate. Keys live for the run and are never written anywhere.
 */

/** ASN.1 identifier octets, in decimal. */
const TAG = {
  bitString: 3,
  boolean: 1,
  dnsName: 130,
  explicitExtensions: 163,
  explicitVersion: 160,
  integer: 2,
  ipAddress: 135,
  objectId: 6,
  octetString: 4,
  sequence: 48,
  set: 49,
  utcTime: 23,
  utf8: 12,
} as const;

/** The DER length of a body under 64 KiB: short form, or 1 or 2 length bytes. */
const length = (size: number): Buffer => {
  if (size < 128) return Buffer.from([size]);
  if (size < 256) return Buffer.from([129, size]);
  return Buffer.from([130, Math.floor(size / 256), size % 256]);
};

const der = (tag: number, ...parts: readonly Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
};

const sequence = (...parts: readonly Buffer[]) => der(TAG.sequence, ...parts);

/** A number in base 128, every byte but the last with its high bit set. */
const base128 = (value: number, continued = 0): readonly number[] =>
  value < 128
    ? [value + continued]
    : [...base128(Math.floor(value / 128), 128), (value % 128) + continued];

const objectId = (dotted: string): Buffer => {
  const [first = 0, second = 0, ...rest] = dotted.split(".").map(Number);
  return der(
    TAG.objectId,
    Buffer.from([
      first * 40 + second,
      ...rest.flatMap((part) => base128(part)),
    ]),
  );
};

const ECDSA_SHA256 = objectId("1.2.840.10045.4.3.2");

const name = (commonName: string) =>
  sequence(
    der(
      TAG.set,
      sequence(objectId("2.5.4.3"), der(TAG.utf8, Buffer.from(commonName))),
    ),
  );

const extension = (id: string, value: Buffer) =>
  sequence(objectId(id), der(TAG.octetString, value));

const pem = (label: string, body: Buffer): string =>
  `-----BEGIN ${label}-----\n${(body.toString("base64").match(/.{1,64}/gu) ?? []).join("\n")}\n-----END ${label}-----\n`;

const hostName = (host: string) =>
  /^[0-9.]+$/u.test(host)
    ? der(TAG.ipAddress, Buffer.from(host.split(".").map(Number)))
    : der(TAG.dnsName, Buffer.from(host));

/** Basic constraints, and the names the certificate is valid for. */
const extensions = (authority: boolean, hosts: readonly string[]) =>
  der(
    TAG.explicitExtensions,
    sequence(
      extension(
        "2.5.29.19",
        sequence(...(authority ? [der(TAG.boolean, Buffer.from([255]))] : [])),
      ),
      ...(hosts.length === 0
        ? []
        : [extension("2.5.29.17", sequence(...hosts.map(hostName)))]),
    ),
  );

export type Authority = {
  /** The certificate, as PEM. */
  readonly certificate: string;
  readonly key: KeyObject;
  readonly subject: string;
};

type Request = {
  readonly authority?: Authority;
  readonly hosts?: readonly string[];
  readonly serial: number;
  readonly subject: string;
};

type Signer = { readonly key: KeyObject; readonly subject: string };

/** The part of a certificate that the issuer signs: valid from 2020 to 2049. */
const body = (request: Request, signer: Signer, publicKey: KeyObject) =>
  sequence(
    der(TAG.explicitVersion, der(TAG.integer, Buffer.from([2]))),
    der(TAG.integer, Buffer.from([request.serial])),
    sequence(ECDSA_SHA256),
    name(signer.subject),
    sequence(
      der(TAG.utcTime, Buffer.from("200101000000Z")),
      der(TAG.utcTime, Buffer.from("491231235959Z")),
    ),
    name(request.subject),
    publicKey.export({ format: "der", type: "spki" }),
    extensions(request.authority === undefined, request.hosts ?? []),
  );

/**
 * A certificate for `subject` and for every name in `hosts`, signed by
 * `authority`. Without an authority it signs itself and is one.
 */
export const issue = (request: Request): Authority => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const signer = request.authority ?? {
    key: privateKey,
    subject: request.subject,
  };
  const signed = body(request, signer, publicKey);
  return {
    certificate: pem(
      "CERTIFICATE",
      sequence(
        signed,
        sequence(ECDSA_SHA256),
        der(
          TAG.bitString,
          Buffer.from([0]),
          sign("sha256", signed, signer.key),
        ),
      ),
    ),
    key: privateKey,
    subject: request.subject,
  };
};
