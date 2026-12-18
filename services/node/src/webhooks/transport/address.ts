import { isIP } from "node:net";

/** Where an address sits; every webhook may reach `public` and nothing else by default. */
export type AddressClass =
  "loopback" | "metadata" | "private" | "public" | "reserved";

const HEXTETS = 8;
const OCTETS = 4;

const parseV4 = (text: string): readonly number[] | undefined => {
  const parts = text.split(".");
  if (parts.length !== OCTETS) return undefined;
  const numbers = parts.map((part) =>
    /^\d{1,3}$/u.test(part) ? Number(part) : Number.NaN,
  );
  return numbers.every((part) => part <= 255) ? numbers : undefined;
};

const groupsOf = (part: string): string[] =>
  part === "" ? [] : part.split(":");

/** Rewrites a trailing dotted IPv4 as two hextets. */
const withoutDots = (text: string): string | undefined => {
  const cut = text.lastIndexOf(":") + 1;
  const tail = text.slice(cut);
  if (!tail.includes(".")) return text;
  const octets = parseV4(tail);
  if (octets === undefined) return undefined;
  const [a = 0, b = 0, c = 0, d = 0] = octets;
  const high = ((a << 8) | b).toString(16);
  const low = ((c << 8) | d).toString(16);
  return `${text.slice(0, cut)}${high}:${low}`;
};

/** Expands an IPv6 text into eight hextets. */
const parseV6 = (text: string): readonly number[] | undefined => {
  const plain = withoutDots(text.split("%")[0]?.toLowerCase() ?? "");
  if (plain === undefined) return undefined;
  const [head = "", tail, extra] = plain.split("::");
  if (extra !== undefined) return undefined;
  const left = groupsOf(head);
  const right = tail === undefined ? [] : groupsOf(tail);
  const missing = HEXTETS - left.length - right.length;
  if (tail === undefined ? missing !== 0 : missing < 1) return undefined;
  const fill = Array.from<string>({
    length: tail === undefined ? 0 : missing,
  }).fill("0");
  const numbers = [...left, ...fill, ...right].map((part) =>
    /^[\da-f]{1,4}$/u.test(part) ? Number.parseInt(part, 16) : Number.NaN,
  );
  return numbers.length === HEXTETS && numbers.every((part) => part >= 0)
    ? numbers
    : undefined;
};

const classifyV4 = (octets: readonly number[]): AddressClass => {
  const [a = 0, b = 0, c = 0, d = 0] = octets;
  if (a === 169 && b === 254) return "metadata";
  if (a === 100 && b === 100 && c === 100 && d === 200) return "metadata";
  if (a === 127) return "loopback";
  if (a === 10) return "private";
  if (a === 172 && b >= 16 && b <= 31) return "private";
  if (a === 192 && b === 168) return "private";
  if (a === 100 && b >= 64 && b <= 127) return "private";
  const reserved =
    a === 0 ||
    a >= 224 ||
    (a === 192 && b === 0 && c <= 2) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113);
  return reserved ? "reserved" : "public";
};

const classifyV6 = (hextets: readonly number[]): AddressClass => {
  const [h0 = 0, h1 = 0, h2 = 0, h3 = 0, h4 = 0, h5 = 0, h6 = 0, h7 = 0] =
    hextets;
  const zeroPrefix = h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0;
  if (zeroPrefix && h5 === 65_535) {
    return classifyV4([h6 >> 8, h6 & 255, h7 >> 8, h7 & 255]);
  }
  if (zeroPrefix && h5 === 0 && h6 === 0 && h7 === 1) return "loopback";
  if (h0 === 64_768 && h1 === 3778 && h7 === 596) return "metadata";
  if (zeroPrefix && h5 === 0) return "reserved";
  if ((h0 & 65_024) === 64_512) return "private";
  if ((h0 & 65_472) === 65_152) return "metadata";
  if ((h0 & 65_472) === 65_216) return "private";
  if (h0 === 100 && h1 === 65_435) return "reserved";
  // Public means inside 2000::/3 and outside its special-purpose blocks.
  const globalUnicast = (h0 & 57_344) === 8192;
  const special =
    (h0 === 8193 && (h1 < 512 || h1 === 3512)) ||
    h0 === 8194 ||
    (h0 === 16_383 && h1 < 4096);
  return globalUnicast && !special ? "public" : "reserved";
};

/**
 * One spelling per address: dotted IPv4, or eight hex groups for IPv6, with
 * an IPv4-mapped IPv6 address written as its IPv4. Undefined when unparsable.
 */
export const canonicalAddress = (address: string): string | undefined => {
  const family = isIP(address);
  if (family === 4) return parseV4(address)?.join(".");
  if (family !== 6) return undefined;
  const hextets = parseV6(address);
  if (hextets === undefined) return undefined;
  const [h0, h1, h2, h3, h4, h5 = 0, h6 = 0, h7 = 0] = hextets;
  const mapped =
    [h0, h1, h2, h3, h4].every((part) => part === 0) && h5 === 65_535;
  return mapped
    ? [h6 >> 8, h6 & 255, h7 >> 8, h7 & 255].join(".")
    : hextets.map((part) => part.toString(16)).join(":");
};

/** Classifies an IP literal; anything unparsable is `reserved`, so it fails closed. */
export const classifyAddress = (address: string): AddressClass => {
  const family = isIP(address);
  if (family === 4) {
    const octets = parseV4(address);
    return octets === undefined ? "reserved" : classifyV4(octets);
  }
  if (family === 6) {
    const hextets = parseV6(address);
    return hextets === undefined ? "reserved" : classifyV6(hextets);
  }
  return "reserved";
};

export type DestinationPolicy = {
  readonly allowPrivate: boolean;
  /** The Node's own interface addresses, in `canonicalAddress` form; a public one counts as private. */
  readonly own?: ReadonlySet<string>;
  readonly secure: boolean;
};

/**
 * The refusal code for a destination, or undefined when the policy permits it.
 * The Node's own loopback counts as private: a hook reaches it when it allows
 * private addresses and never otherwise, whether its URL names an address or
 * a name that resolves there. A public address of one of the Node's own
 * interfaces counts as private, since the host routes it to itself; every
 * other class keeps its place. Plain HTTP goes to true loopback alone.
 */
export const refusalOf = (
  addresses: readonly string[],
  policy: DestinationPolicy,
): "address_refused" | "insecure_destination" | undefined => {
  if (addresses.length === 0) return "address_refused";
  const classes = addresses.map((address) => {
    const kind = classifyAddress(address);
    return kind === "public" &&
      policy.own?.has(canonicalAddress(address) ?? "") === true
      ? "private"
      : kind;
  });
  const permitted = classes.every(
    (kind) =>
      kind === "public" ||
      ((kind === "loopback" || kind === "private") && policy.allowPrivate),
  );
  if (!permitted) return "address_refused";
  return policy.secure || classes.every((kind) => kind === "loopback")
    ? undefined
    : "insecure_destination";
};
