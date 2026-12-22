# How to check what the README claims

## One command

```sh
npm ci && npm run verify
```

It needs no keys and sends nothing. It compares the Wasm in this repository with the contract on
testnet, and looks up every transaction of the recorded run. CI builds the Wasm from the source and
compares it as well.

## The recorded run

[evidence.json](evidence.json) is what `npm run demo -- --docker --record` wrote on 22 December 2026.
It holds all steps, and the page plays it. These are its transactions, all for agreement 7 of the
contract
[`CDEGWJ27YILBPKFMXCFOZBHA4W6WYQ53KYDUJG7MV42BBPB3R4X4CYCM`](https://stellar.expert/explorer/testnet/contract/CDEGWJ27YILBPKFMXCFOZBHA4W6WYQ53KYDUJG7MV42BBPB3R4X4CYCM):

| Step | Transaction |
| --- | --- |
| Customer opens agreement 7: 100 XLM to the vendor for source that builds | [`open`](https://stellar.expert/explorer/testnet/tx/b66aa0ccc347623339c471d423c0dc79894f9100ac92b248de172629df55ea90) |
| Vendor accepts these exact terms | [`accept`](https://stellar.expert/explorer/testnet/tx/f2a82e9f86c847f48a9d71cc027766ddc0ec92732b8d59175260861399ad26cc) |
| Custodian 1 checks the statement and its own share, and puts release 1.0.0 on the ledger as deposit 1 | [`deposit`](https://stellar.expert/explorer/testnet/tx/bfa4ff42592eccaa16e3c08ecdc0fb9865037d6d8bdf17113979d25be9748c8c) |
| Custodian 2 checks its own share and the same statement, and confirms deposit 1. Contract has paid the vendor 100 XLM upon the second confirmation | [`confirm`](https://stellar.expert/explorer/testnet/tx/e9e71b4cb16b3d12e167e785e604e37283b78dba7369955911df3639f020365c) |
| Custodian 3 checks its own share and the same statement, and confirms deposit 1 | [`confirm`](https://stellar.expert/explorer/testnet/tx/b0acbaec772e85af54ffe55b0912fb2b96144189bc1d704e4367059652b0c4a6) |
| Customer asks for the source | [`request_release`](https://stellar.expert/explorer/testnet/tx/dfb359e731ce8214d14f13ec2f7a17fbb2656a9adb01b7fa803b59e3446f1462) |
| Vendor checks in, which cancels the request | [`check_in`](https://stellar.expert/explorer/testnet/tx/bc589204cf8471a542a2536c70eebb44228bbe16878c64ec8eaf7831d0ed3f8f) |
| Customer asks again. The vendor has 20 seconds to answer, weeks in real life | [`request_release`](https://stellar.expert/explorer/testnet/tx/db6bc8794df987049af3b690a4eb2e2ceb960929eeb71fa6c80d9bc5d2683b66) |
| Custodian 3 hands its share of deposit 1 over to the customer | [`hand_over`](https://stellar.expert/explorer/testnet/tx/e35b2c672cfc48330d68a665d44fa5a6f1cb8791882b4d00c6c45a04a049e33b) |
| Custodian 2 hands its share of deposit 1 over to the customer | [`hand_over`](https://stellar.expert/explorer/testnet/tx/4e115a8cff6c5d8e8ad6c96ecd0a1221103138e4c9422af74260c77555ade33b) |

## The build at GitHub

[github-build.json](github-build.json) is a proof as an auditor gets it. It opens the statement that
GitHub signed in [this run](https://github.com/nexbridge-xyz/handover/actions/runs/51010912293) of
[example-release.yml](../.github/workflows/example-release.yml), for agreement 14. `npm run verify`
checks GitHub's signature and the ledger, and builds the example again to compare the result.

| Step | Transaction |
| --- | --- |
| Customer opens agreement 14, which names this repository and its workflow at one commit | [`open`](https://stellar.expert/explorer/testnet/tx/7b6d9bc28d28fd54603a0eb667ee720f2c8215151bf7238fdb4b1fc9d7601da3) |
| Vendor accepts these exact terms | [`accept`](https://stellar.expert/explorer/testnet/tx/8e49103fcd685449fc271102609b945b95019c09f4bbc4c8d8379f2623797737) |
| Custodian 1 checks GitHub's signature and its own share, and deposits | [`deposit`](https://stellar.expert/explorer/testnet/tx/22350cbf087bf03959afa61a9ef3ddf78297f86b4a04d6fa95f35be836ac2db6) |
| Custodian 2 does the same and confirms, and the contract pays the vendor | [`confirm`](https://stellar.expert/explorer/testnet/tx/1e774cc3ace8e196ea62b54e5f4cee3d6a7b6b96b481c5b024307ec5c8655bda) |
| Custodian 3 confirms | [`confirm`](https://stellar.expert/explorer/testnet/tx/c12ccf5d5c40e91c47f3be1711a9bacbe4e358c785dd914b279b496e84353e7b) |

[github-keys.json](github-keys.json) has the keys that GitHub published on that day at
[token.actions.githubusercontent.com](https://token.actions.githubusercontent.com/.well-known/jwks).
The page needs this copy, because browsers may not read them from there.

## Who might cheat, and what stops it

"Demo" means that the demo tries it in front of you. The names are those of the tests: Rust names are in
[test.rs](../contracts/handover/src/test.rs), and the others in the file that is given.

### The vendor wants the money without giving its source

| Attempt | What stops it | Test |
| --- | --- | --- |
| Signs the statement itself | Custodians accept only GitHub's signature | Demo. evidence: "a token from anyone but the issuer is refused" |
| Uses another repository, workflow, commit or its own machine | The token names all four | evidence: "a token for anything else is refused" |
| Changes the statement afterwards | GitHub signed its hash | evidence: "a statement that was changed after GitHub signed it is refused" |
| Presents an old build, or that of another deposit | The token has a date, and the statement names the deposit | evidence: "an old build is refused", "a statement about another deposit is refused" |
| Replaces parts of the key after the build | The statement covers all sealed parts | evidence: "key parts that were swapped after the build are refused" |
| Commits the finished program and builds nothing | It must not exist before the build | build: "software that is there before the build proves nothing" |
| Lets the build fetch what the customer will not have | The build has no network | build: "the container has no network and sees nothing else" |
| Hides a part of its software in an image | Only Docker Official Images, by digest | build: "only Docker Official Images with a digest are used" |
| Keeps files out of the deposit with `.gitattributes` | The export ignores such rules | build: "nothing that was committed can be kept out of a deposit unseen" |
| Swaps committed files while it fetches dependencies | The statement counts them among the prepared files | build: "the contents tell written code, binaries and prepared files apart" |
| Lets a build server deposit on after the last person has left | A deposit is no check-in | `a_check_in_cancels_a_request_and_a_deposit_does_not` |

### Somebody wants to read the source early

| Attempt | What stops it | Test |
| --- | --- | --- |
| All custodians put their shares together | The customer's part is missing | Demo. envelope: "neither side opens the archive without the other" |
| The customer tries alone, or with one custodian | The other shares are missing | envelope: the same test |
| Somebody copies the ledger and breaks X25519, or ML-KEM-768 | It takes both to open a share | Demo. envelope: "somebody who breaks either ML-KEM-768 or X25519 cannot open a sealed message" |
| A sealed share is used in another agreement, or by another reader | Each is bound to its place | envelope: "a sealed message opens only for its reader and in its context" |
| Somebody who has a party's Stellar key replaces its encryption key | It takes the party's ML-DSA-65 key too | `a_profile_change_needs_the_current_signing_key` |
| The customer asks for the source while the vendor is there | The check-in must be overdue, and the vendor can answer | `a_silent_vendor_leads_to_a_release` |

### A custodian wants the money without the work, or does harm

| Attempt | What stops it | Test |
| --- | --- | --- |
| Hands over a share that it made up | The contract compares it with the commitment | Demo. `a_custodian_gets_nothing_for_a_wrong_share` |
| Confirms twice, or is no custodian | The contract | `only_custodians_confirm_and_only_once` |
| Puts a spoiled copy of a release on the ledger | It does not count as the same release | custodian: "a spoiled copy on the ledger does not keep out the genuine release" |
| Does nothing | The next one steps in | custodian: "the next custodian steps in when the first does nothing" |
| Serves a wrong file | Files are found by their SHA-256 | customer: "a custodian that serves another file is skipped" |
| Floods or stalls those who download from it | Limits for size and time | service: "a hostile service can neither flood nor stall those who use it" |

### Others

| Attempt | What stops it | Test |
| --- | --- | --- |
| A stranger fills a custodian's disk | Only files that GitHub vouched for are taken, and once | service: "only archives that belong to a release are taken" |
| Somebody changes the program on its way to the customer | `check` compares its SHA-256 with the statement | Demo. customer: "software that differs in one byte is not covered" |
| Anyone calls a function in somebody else's name | Each function asks for a signature | `nothing_happens_without_a_signature` |
| The customer closes the agreement to save the custodians' fees for a release | The money stays until the end date | `after_a_release_only_the_custodians_fees_stay` |
| An account that cannot receive money holds up the others | A failed payment is skipped | `an_account_that_cannot_be_paid_does_not_hold_up_the_others` |

## Do the tests notice mistakes?

[cargo-mutants](https://mutants.rs) made 186 small changes to the contract, such as `<` instead of
`<=`, or a function that does nothing. Nine of them do not compile. The 34 tests of the contract catch
the other 177.

```sh
cargo install cargo-mutants && cargo mutants -d contracts/handover
```

## What nobody has checked yet

- The workflow has run at GitHub for our own example only. Its custodians had no public address, so the
  job has not sent a deposit to a custodian's service yet. We passed on its artifact instead.
- There was no audit of the contract or of the encryption.
- No vendor, customer or escrow agent has tried it.
- The fees in the README are those of testnet.
