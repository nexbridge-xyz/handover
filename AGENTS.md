# Handover, for coding agents and other developers

## Start the demo

```sh
npm ci && npm run demo
```

Needs Node.js 22.12 or later and access to `soroban-testnet.stellar.org` and
`friendbot.stellar.org`. No keys, no settings. It takes two to three minutes, prints each step with a
link to its transaction, and ends with exit code 0 and `Agreement N of https://stellar.expert/…`.

`npm run web` starts the same in a browser at the address that it prints.

## Check a change

| Command | Needs |
| --- | --- |
| `npm run typecheck` | |
| `npm test` | Docker for two tests, and root for one of them. They are skipped otherwise. |
| `npm test` in `examples/billing-engine` | |
| `cargo test`, `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings` | Rust, which `rust-toolchain.toml` picks |
| `npm run verify` | testnet; checks the claims in the README with it |
| `npm run real-program -- ach` | Docker and a network; takes a program from `docs/RECIPES.md` through pack, build, encryption and rebuild |

After a change of the contract: `npm run build:contract` and `npm run bindings` (both need
[Stellar CLI](https://developers.stellar.org/docs/tools/cli) 30.0.1), then
`HANDOVER_SECRET=S… npm run handover -- deploy`, put the new address in `src/networks.ts`, and record
a run.

`npm run demo -- --github nexbridge-xyz/handover --docker --record` records one, in `docs/recorded-run`.
It needs the GitHub CLI, signed in with write access. GitHub builds the commit that is on `main`, so
push first. Then update the numbers in the README and in `docs/VERIFICATION.md`.

## Map

| Path | What |
| --- | --- |
| `contracts/handover/src/lib.rs` | The contract. `types.rs` has the terms and the errors, `storage.rs` the lifetime of entries. |
| `src/envelope.ts` | All encryption, except for `src/identity.ts`, which holds a party's keys |
| `src/evidence.ts` | What custodians, customer and auditor check about a build |
| `src/release.ts` | What the build server does after the build |
| `src/custodian.ts`, `src/customer.ts`, `src/proof.ts` | What each party does. They do not know whether they run in Node or in a browser. |
| `src/escrow.ts` | Calls the contract |
| `src/node/` | The parts for Node: `action.ts` is what the workflow runs, `build.ts` packs and builds, `service.ts` is a custodian's service, `github.ts` starts the workflow for the demo |
| `src/scenario.ts` | The demo's story, for the terminal and the page. `stand-in.ts` builds and signs in GitHub's place. |
| `src/cli/main.ts` | The command line |
| `.github/workflows/deposit.yml` | The workflow that vendors call, as `example-release.yml` does |
| `docs/RECIPES.md` | How to call it for programs in seven languages. `real-programs.yml` tries all of them with `test/real-program.ts`. |
| `web/` | Two pages. `index.html` tells the story as a moving picture, which can follow a real run of the scenario. `details.html` explains the technical part, and lets visitors check `docs/recorded-run` (`recorded.ts`). |
| `web/story/` | The moving picture. `story.ts` says what moves and when, and `town.svg` is what it moves. |

## Rules

- `src/generated/contract.ts` is generated, and so is `wasm/handover.wasm`. CI compares both with the
  contract.
- `profileMessage` in `src/identity.ts` and `profile_message` in the contract must give the same bytes.
  One test on each side compares them with the same hash.
- `.github/workflows/deposit.yml` runs for vendors who gain from cheating. Read the comment at its top
  before you change it. Agreements name its commit, so a change reaches only new agreements.
- Everything in `src` outside `src/node`, `src/cli`, `src/demo.ts` and `src/verify.ts` also runs in the
  browser. Use WebCrypto there, not `node:crypto`.
- A refusal that will never change is a `VerificationError` or a `ContractRefusal`. A custodian tries
  again after any other error.
- Never commit an identity file or a secret key. The one exception is the made-up customer of the
  recorded run.
