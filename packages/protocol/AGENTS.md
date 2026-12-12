# `@maiaos/protocol` rules

Follow the root [AGENTS.md](../../AGENTS.md) and these narrower rules. Read the
[protocol README](./README.md) and the
[normative contracts](https://maia-os.vllnt.com/en/docs/reference/contracts) before changing a
public schema.

- Organize source by protocol concept (`envelope`, `capability`, `local-node`,
  `session`), never by declaration kind. Do not add `common`,
  `constants`, `helpers`, `types`, `shared`, or `utils` catch-all modules.
- A wire tag, compatibility version, identifier grammar, frame bound, or other
  public policy value stays beside the runtime schema that enforces it.
- Derive exported TypeScript types from their owning runtime schemas. A manual
  generic type is allowed only when the runtime-schema library cannot express
  the generic relationship without losing type safety.
- Effect Schema is the sole runtime validator. Import it from the public
  `effect/Schema` subpath, compile synchronous service-free decoders once, and
  expose only the Maia-owned `RuntimeParser`/`RuntimeSchema` facade from the
  package root. Zod imports, re-exports, dynamic loads, and dependencies are
  forbidden.
- Every object boundary rejects excess properties with input reporting
  disabled. Never use an empty `Schema.Struct({})` as an exact empty object or a
  constrained `Schema.Record` when invalid keys could be discarded; preserve
  these Effect-specific invariants with negative fixtures.
- Protocol runtime modules are a static schema graph. Do not use dynamic
  `import()` or CommonJS `require`; a real lazy adapter boundary belongs outside
  `@maiaos/protocol`.
- `src/index.ts` is the curated public package surface only. Source modules
  import the semantic module they need and never use the package entrypoint as
  an internal dependency.
- Every `index.ts` is a transport-neutral entry and never exports an Effect
  Schema value or the Effect adapter. Another scope's Effect Schema values
  come through that scope's one private `effect-schema.ts` entry, which no
  `index.ts` imports ([D-062](https://maia-os.vllnt.com/en/docs/decisions#d-062)). The
  `scope-entry-imports` rule rejects an index that imports such an entry, and
  the build fails when any scope `index.d.ts` or package export reaches
  `effect`.
- Public export names are locked in `public-exports.json`; regenerate it with
  `node scripts/quality/protocol-public-exports.mjs --write` only for a
  reviewed public change.
- Describe every request method in a feature descriptor (`<scope>/feature.ts`).
  Its `projections` field is the one per-surface exposure record: CLI, MCP
  tools, Desktop, mobile, voice and `agent`. An `agent` value other than
  `eligible` carries a one-line reason. A method with no descriptor fails the
  registry test, `scripts/quality/registry-parity.mjs` and a type check; do
  not keep an exposure table beside the registry.
- A scope may instead keep one file per operation under
  `<scope>/operations/` (`board` does): each file exports one
  `<METHOD>_OPERATION` descriptor `as const satisfies
MaiaFeatureOperationDescriptor`, and `feature.ts` lists them in registry
  order. The registry, the catalog lock and the parity check read it as
  they read an inline entry.
- An operation with `cli: false` or `paired: false` has one row in
  `MAIA_SURFACE_GAPS` (`feature/testing/surface-gaps.ts`): one reason from
  the fixed list there and, for a pending one, the ask that closes it
  (`SP-R<n>`). The descriptor stays the exposure record; the table holds the
  reason alone, which checks read and no program does (D-367). The compiler
  and the parity check fail an operation that misses a surface without a row,
  and a row left for an operation that has both. The module sits in
  `testing/`, which no build emits and no production module may import, so
  no bundle carries it.
- Protocol wire values and public facade types remain transport-neutral. Raw
  Effect Schema composition stays private; do not import Effect runtime
  services, XState, Node built-ins, client adapters, storage implementations,
  or service handlers.
- Every exported schema or public policy change requires strict positive and
  negative fixtures plus compatibility documentation. Do not export a private
  implementation limit merely to remove a duplicate literal.
