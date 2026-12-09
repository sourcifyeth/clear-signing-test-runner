# CLAUDE.md

Context for future Claude sessions on `@ethereum-sourcify/clear-signing-test-runner`.

## What this is

A CLI that drives [`@ethereum-sourcify/clear-signing`](https://github.com/sourcifyeth/clear-signing) against ERC-7730 `.tests.json` fixtures and emits a strict `results.json`. The output is consumed by the `clear-signing-tests` workflow in [`ethereum/clear-signing-erc7730-registry`](https://github.com/ethereum/clear-signing-erc7730-registry) — **the output shape is a hard external contract**, defined in `.github/test-results/README.md` of that registry. Do not invent fields; do not rename; do not reorder optional keys in ways that break the spec.

## Build & run

```bash
npm install
npm run build        # tsc + chmod +x dist/cli.js
npm test             # tsc && node --test
node dist/cli.js <tests-file> -o <results-file> [--verbose]
```

Node >= 22. ESM only. TypeScript with `moduleResolution: "NodeNext"`. Requires `@ethereum-sourcify/clear-signing >= 0.2.0` — the runner uses `createFilesystemResolver` from the `@ethereum-sourcify/clear-signing/filesystem` subpath, wired into `format()` as `{ type: "custom", resolver }`. The pre-0.2.0 `{ type: "embedded" }` resolver was removed; pre-0.1.5 wrapped descriptors as `.mjs` modules. The git history of `runner.ts` / `descriptor-index.ts` shows both older patterns if you ever need to pin to an older library.

## Module layout

```
src/
  cli.ts              commander entrypoint, shebang preserved by tsc
  runner.ts           orchestration — load → format/formatTypedData →
                      compare → write atomic. Dispatches calldata vs
                      EIP-712 by presence of `rawTx` vs `data` on the case.
  raw-tx.ts           viem.parseTransaction → {chainId, to, data, value}
  descriptor-index.ts builds a whole-registry RegistryIndex — walks
                      every calldata-*/eip712-* file under <root>/registry
                      and <root>/ercs so embedded `calldata` formatters
                      can resolve the contracts they call into
  data-provider.ts    maps fixture dataProvider → ExternalDataProvider
                      (tokens/addressNames/nftCollectionNames/blockTimestamps)
  chain-info.ts       lazy fetch + cache of chainid.network/chains_mini.json
                      with retry/backoff; powers resolveChainInfo
  render-mapper.ts    DisplayModel → {intent, owner?, fields} (the spec shape)
  compare.ts          deep-equal + first-divergence message for fail status
  types.ts            input/output shapes (RenderedDisplay, ResultsFile,
                      v2 calldata + eip712 test case unions, etc.)
  index.ts            library surface — exports runTests + types
```

## Output contract — the four statuses

Source of truth: `.github/test-results/README.md` in the registry, plus the four `*.example.json` files alongside.

| `status`   | `rendered` | `message`            | When |
| ---------- | ---------- | -------------------- | ---- |
| `pass`     | required   | omitted              | mapped output deep-equals `expected` |
| `fail`     | required   | optional             | model rendered but diverges from `expected` |
| `error`    | omitted    | **required**         | case threw (decode failure, library error, etc.) |
| `skipped`  | omitted    | **required**         | runner opted out of running it |

`runner` is a literal constant. `implementation` is `@ethereum-sourcify/clear-signing@<version>` where version is imported at build time via `import pkg from "@ethereum-sourcify/clear-signing/package.json" with { type: "json" }` (the library's `exports` field exposes `./package.json` since 0.1.3).

Exit code is `0` iff the runner ran to completion. A failing case does **not** cause a non-zero exit. Non-zero is reserved for runner-level failures (bad input path, library import failure).

## Field-value mapping rules

The library returns a `DisplayModel`; we flatten it to `{intent, interpolatedIntent?, owner?, fields}`:

- **`intent`** is the literal/un-interpolated form (the library's `intent` after string-coercion via `renderIntent` — when intent is a Record we join `key: value` pairs with commas).
- **`interpolatedIntent`** is copied from `model.interpolatedIntent` when present, omitted otherwise. The registry spec compares this exactly: if `expected.interpolatedIntent` is set, actual must match; if both sides omit it, equal; if one is present and the other isn't, mismatch.
- **`owner`** is copied from `model.metadata?.owner` when defined, omitted otherwise — same treatment as `interpolatedIntent`. It must not be coerced to `""`: the v2 test schema requires only `intent` and `fields` (registry commit `03a0ba7`), so descriptors with no `metadata.owner` have fixtures that omit `owner`, and an invented `""` would never equal the fixture's `undefined`.
- **`fields`** is an ordered `Array<{label, value}>` (since runner v0.2.0 / registry spec commit `8a4380b`). Order matches the descriptor's field declaration order and is significant. Duplicate labels are preserved (array-iteration paths like `signers.[]` legitimately emit the same label multiple times). `mapFields` walks `model.fields` in order, appends a `{label, value}` for each `DisplayField`, and recurses-and-appends for each `DisplayFieldGroup`.

Field-value rules:

- **String** by default — `field.value` verbatim. This includes `addressName` / `interoperableAddressName` fields: emit the library's resolved string (whether it's a human-readable name or a raw address fallback). **Do not** split into a `{Name, Address}` object — only the `calldata` formatter produces a nested object.
- **Group (`DisplayFieldGroup`)**: **flatten in place**. Drop the group `label` and append the group's inner entries to the parent array in order. Nested groups recurse and flatten the same way. Test fixtures author `expected.fields` this way too — no group wrappers.
- **`calldata` with `embeddedCalldata.display`**: emit a recursive `{intent, interpolatedIntent?, owner?, fields: [...]}` object — same shape as top-level rendered, with `fields` itself an array. The aave fixture doesn't exercise this path, but the kiln-fee-splitter-factory does.

`compareRendered` is **index-based** on `fields`: same length, same label and value at each index, recursive on nested displays. Mismatch messages use `fields[i].label` / `fields[i].value` paths.

## Verified outcome on aave

Against `registry/aave/testsv2/calldata-lpv2.tests.json` in [`ethereum/clear-signing-erc7730-registry`](https://github.com/ethereum/clear-signing-erc7730-registry) (`master`) with library `>= 0.1.4`, all three cases pass:

- Repay All USDC variable rate — pass
- Manage collateral — disable WETH — pass
- Withdraw Max WETH to sosalkin.eth — pass

The earlier `threshold`/`message` constant-substitution and addressName rendering issues were resolved upstream (library 0.1.4) and locally (mapper change to emit plain strings for `addressName`). Future regressions on this fixture should be tracked back to the library before the runner.

## v2 test schema

Source of truth: [`specs/erc7730-tests-v2.schema.json`](https://github.com/ethereum/clear-signing-erc7730-registry/blob/master/specs/erc7730-tests-v2.schema.json). Tests live at `registry/<entity>/testsv2/<descriptor>.tests.json` (not the legacy `shared-tests/`). A case is either:

- **Calldata** — has `rawTx` (unsigned hex), optional `from` (checksummed signer address, only set when the descriptor references `@.from`), optional `txHash` (reference only). Decoded via viem, routed through `format()` with `Transaction.from` set from `tc.from` when present. Pre-schema-change fixtures used signed `rawTx` and the runner ecrecovered the signer — that path is gone now.
- **EIP-712** — has `data: {types, primaryType, domain, message}` (no `rawTx`). Routed through `formatTypedData()`. We inject `account: "0x0…0"` because the schema doesn't carry one; the library uses it only for `@.from` references.

`dataProvider` supports four static blocks (`tokens`, `addressNames`, `nftCollectionNames`, `blockTimestamps`) plus the dynamically-fetched chain info — see the data-provider table in the README.

## Descriptor loading & `includes`

`descriptor-index.ts` does **no staging** — files are read straight from the registry checkout via `import(path, { with: { type: "json" } })` (since `@ethereum-sourcify/clear-signing@0.1.5`).

**Whole-registry indexing.** Every `calldata-*.json` / `eip712-*.json` under `<root>/registry/**` and `<root>/ercs/**` gets indexed, not just the descriptor the test file points at. Reason: descriptors with `format: "calldata"` fields embed inner calls into other contracts (kiln-fee-splitter-factory targets any of the sibling Vault descriptors, for instance). The library renders those inner calls by recursively calling `format()` with the same resolver options, so every contract that *could* be embed-called needs to be in the index — otherwise the inner field renders as `NO_DESCRIPTOR`. Empirically, indexing the full upstream registry (~650 descriptors with recursive include merge) takes ~60ms per invocation. Tests/, testsv2/, and dot-directories are skipped during the walk.

**Registry root detection.** Walks up from the descriptor's path looking for a directory named `registry`; the root is its parent (so `<root>/registry/<entity>/**` and `<root>/ercs/**` both sit beneath it). If detection fails (synthetic fixtures outside the registry layout), falls back to single-descriptor mode using platform-aware `commonAncestorDir` over the include chain (comparing Windows drive/UNC roots and segments case-insensitively while preserving POSIX case-sensitivity). Stored `RegistryIndex` paths are always normalized to POSIX `/` separators (`toPosixRelativePath`) even when `descriptorDirectory` is a native OS path.

**Why `descriptorDirectory` matters.** Through at least 0.1.8 the library's `resolveIncludePath` walks `..` segments against the index value and silently drops `..` once it runs out of segments to pop. If we stored bare basenames, an include like `"../../ercs/foo.json"` from a common file would have its traversal absorbed and resolve to the wrong filesystem location. Anchoring `descriptorDirectory` at the registry root (and storing each descriptor as its full path relative to that root) gives the library's `..` math enough leading segments to land correctly.

**Per-descriptor indexing** uses the **merged** form: each descriptor is loaded recursively through its `includes` chain, folded via the library's exported `mergeDescriptors` (since 0.1.7). Without merging we'd miss deployments declared only in an include (the UniswapX / Permit2 pattern). Errors during merge (bad JSON, missing include, cycle) are caught per descriptor — one broken file doesn't kill the whole index.

Cycle detection uses a `seen` set of absolute paths. The single-descriptor fallback throws on cycle; the whole-registry path swallows it via the try/catch around each file. Fix the fixture's chain either way.

Pre-0.1.5 the library used `import(path)` without the JSON attribute, so the runner had to wrap each descriptor (and every transitive include) as a `.mjs` module in a temp dir, rewriting `includes` pointers to match. Git history of this file shows that workaround if needed.

## EIP-712 typed-data indexing

`descriptor-index.ts` handles both branches:
- **Calldata**: walks `context.contract.deployments`, populates `calldataIndex["eip155:chainId:addr"] = file`.
- **Typed-data**: walks `display.formats` keys, extracts primary type via the library's `eip712.extractPrimaryType`, hashes each key with `keccak256` (`@noble/hashes` — the library doesn't expose hashing primitives), and emits `typedDataIndex[caip][primaryType].push({path, encodeTypeHashes})` per `context.eip712.deployments`.

This mirrors the library's internal `indexDescriptor`. When `context.contract` is present, the typed-data branch is skipped — descriptors are one or the other.

If `indexDescriptor` ever lands in the public exports, replace `descriptor-index.ts`'s body with a single call and drop the `@noble/hashes` dep — until then we keep parity with the library by porting the same shape.

## chainid.network fetch

`chain-info.ts` lazy-fetches `https://chainid.network/chains_mini.json` on the first `resolveChainInfo` call, filters each entry to `{name, nativeCurrency}` keyed by chainId string, and caches the result in module-level state for the rest of the process. Up to 4 attempts with exponential backoff (250ms × 3^(attempt-1)) so transient network errors don't fail a CI run.

If a chain isn't in the list, the resolver returns `null` and the library falls back to raw rendering for that field. Do not fail the runner on a missing chain — that's a "we couldn't enrich" outcome, not a runner-level failure.

## Conventions when working in this repo

- Don't read sibling local projects under `/home/manuel/Projects/sourcify/*` (e.g., the local clear-signing checkout). Fetch from GitHub if needed — the user wants this CLI built against the published library.
- Don't re-fetch the library's source files from GitHub one by one. The README is the source of truth; `node_modules/@ethereum-sourcify/clear-signing/dist/*.d.ts` covers anything the README doesn't.
- The test registry to consult is upstream `ethereum/clear-signing-erc7730-registry` on `master` — it carries the v2 test schema and the `testsv2/` fixtures. The old `manuelwedler` fork / `common-test-strategy` branch is obsolete; don't use it.
