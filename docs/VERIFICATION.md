# How to check what the README claims

## One command

```sh
npm ci && npm run verify
```

It sends nothing and needs no keys of yours. It checks that

1. the contract on testnet is the Wasm in this repository, which CI builds from the source,
2. every transaction of the recorded run succeeded and called this contract,
3. GitHub built and signed the release of that run,
4. its customer can open the source with the shares on the ledger, and gets the very same program, and
5. GitHub also built and signed a release of a private repository in another account.

## The recorded run

The [details page](https://nexbridge-xyz.github.io/handover/details.html) lists the steps of this run,
and lets you check it. On 22 December 2026,
`npm run demo -- --github nexbridge-xyz/handover --docker --record` had GitHub build the
[example](../examples/billing-engine) with [example-release.yml](../.github/workflows/example-release.yml),
and played everyone else with new keys. The transactions are for agreement 20 of the contract
[`CDEGWJ27YILBPKFMXCFOZBHA4W6WYQ53KYDUJG7MV42BBPB3R4X4CYCM`](https://stellar.expert/explorer/testnet/contract/CDEGWJ27YILBPKFMXCFOZBHA4W6WYQ53KYDUJG7MV42BBPB3R4X4CYCM):

| Step | Where to see it |
| --- | --- |
| Customer opens agreement 20: 100 XLM to the vendor for source that builds | [`open`](https://stellar.expert/explorer/testnet/tx/b9ff1be38fac44bd1010e21ea60a37f0d587220c9c7758bc702b6d1d37478c24) |
| Vendor accepts these exact terms | [`accept`](https://stellar.expert/explorer/testnet/tx/80571fd3ffe742f4adfe77979291cd565c0496d0760dc627a6669ac6d1b565ca) |
| GitHub packs the source, then builds the software from that pack alone | [`log`](https://github.com/nexbridge-xyz/handover/actions/runs/51021371438) |
| Custodian 1 checks the statement and its own share, and puts release 1.0.0 on the ledger as deposit 1 | [`deposit`](https://stellar.expert/explorer/testnet/tx/22adceecff08472b4ba9ae691199a3ef62d85ca737afd8cbdc4fc68977a078af) |
| Custodian 3 checks its own share and the same statement, and confirms deposit 1. Contract has paid the vendor 100 XLM upon the second confirmation | [`confirm`](https://stellar.expert/explorer/testnet/tx/c1d1f0ad22dd8309a1d25d56107da5b778325b774a3e43dc494e00665c7443ec) |
| Custodian 2 checks its own share and the same statement, and confirms deposit 1 | [`confirm`](https://stellar.expert/explorer/testnet/tx/68d5851a657aac029772ace81fdcfcee0214da2a85752160a89325e9f07a64f1) |
| Customer asks for the source | [`request_release`](https://stellar.expert/explorer/testnet/tx/664d458c42c076955ace6d0bab03d4ec5179ef8481ba91136077f9956071100d) |
| Vendor checks in, which cancels the request | [`check_in`](https://stellar.expert/explorer/testnet/tx/49063b051fe566f7ea992e998a93c617ed1f44b3872f042b346d77a67277ca02) |
| Customer asks again. The vendor has 20 seconds to answer, weeks in real life | [`request_release`](https://stellar.expert/explorer/testnet/tx/c1e3f2df2e08a7b96dc0d5a0424845248cf8e2d9c22d0ba83e922a7d7af583ca) |
| Custodian 3 hands its share of deposit 1 over to the customer | [`hand_over`](https://stellar.expert/explorer/testnet/tx/57bb77a5f70942e3ac773901f803498b6571c0b67f756be8361d98141d492678) |
| Custodian 2 hands its share of deposit 1 over to the customer | [`hand_over`](https://stellar.expert/explorer/testnet/tx/e8e00b2cc03cee92f2aae281357fcbd836112abe14ae3c3518169f40da1375e6) |

[recorded-run](recorded-run) has what it takes to check it again:

| File | What it is |
| --- | --- |
| `steps.json` | All steps, also those without a transaction |
| `proof.json` | What the customer gave its auditor. It opens the statement that GitHub signed. |
| `github-keys.json` | The keys that GitHub published on that day at [token.actions.githubusercontent.com](https://token.actions.githubusercontent.com/.well-known/jwks). The page needs a copy, because browsers may not read them from there. |
| `archive` | The encrypted source, as GitHub made it |
| `customer.identity` | The keys of the customer, who was made up. A real customer keeps them secret. |

GitHub also [released](https://github.com/nexbridge-xyz/handover/releases/tag/agreement-20) the program,
the encrypted source and the sealed shares.

## From another repository

On 28 December 2026 we followed [Use it with your own release](../README.md#use-it-with-your-own-release)
command by command. The vendor was a new private repository in another GitHub account of ours, with a
small program that uses one package from npm. It needed nothing but the file for the workflow: no
secret, and no change of its settings. The customer and two custodians each had a fresh machine, one of
GitHub's, and met the others only on the ledger and on the internet. The transactions are for
agreement 31:

| Step | Where to see it |
| --- | --- |
| Custodian 1 publishes its keys, and the https address of its service | [`publish_profile`](https://stellar.expert/explorer/testnet/tx/930f1aa612df8b92acc24b10184132a7d8638bbcc2467e001db5e7db30b6c680) |
| Customer opens agreement 31, which names the private repository | [`open`](https://stellar.expert/explorer/testnet/tx/5651458a85a9315281485fe3fa7d026f6e48934e0c0340de5f0d94d5150dab4f) |
| Vendor accepts it | [`accept`](https://stellar.expert/explorer/testnet/tx/93a12f57bc8ffe9fbb1a8aed91f230630ceff97aeccdd0ae4267de120441e22d) |
| The vendor's repository calls [deposit.yml](../.github/workflows/deposit.yml) of this one. GitHub builds the release, seals it, signs, and sends it to custodian 1's address | [outside-run/proof.json](outside-run/proof.json), because the log is private |
| Custodian 1 checks it and makes deposit 1, five seconds after GitHub has signed | [`deposit`](https://stellar.expert/explorer/testnet/tx/fc7045bca55f7b74f7e7c8485be84681dbd637f37c42ee4b302c9de4fb69b1fd) |
| Custodian 2, which has no address, gets the files from custodian 1 and confirms. The contract pays the vendor 100 XLM | [`confirm`](https://stellar.expert/explorer/testnet/tx/05f198d59a20e9fd9f6f53fe0c82da3e70916a94351919b1f6d064800a4d974d) |
| Vendor misses its check-in, and the customer asks for the source | [`request_release`](https://stellar.expert/explorer/testnet/tx/000ce12e15779b8ba65a7263ae5e6fcb91e7f4d895005cd824b93951157340fa) |
| Vendor does not answer in time, and custodian 1 hands its share over | [`hand_over`](https://stellar.expert/explorer/testnet/tx/9846a824fd15ef0a578edf26461984bc090b4881467f5597fb873e546e2cb777) |
| Custodian 2 hands its share over as well | [`hand_over`](https://stellar.expert/explorer/testnet/tx/558a3b4da2443e4e97f544990080014e7564b0729dcb3b49e267f5af79c7d2fb) |

The vendor had given the customer nothing but the program. The customer got the encrypted source from
custodian 1, opened it and built it again, which gave the very file that the vendor had shipped. Everyone
can check what GitHub signed about it:

```sh
npm run handover -- audit docs/outside-run/proof.json
```

Some things were not as in real life. We played every party. The periods were minutes instead of days.
Custodian 1's address was a temporary one from
[Cloudflare's tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/), and was closed
after ten minutes. Custodian 3 only published its keys, because two are enough. A new branch started the
release instead of a tag, because our access to that repository did not cover tags.

Earlier that day we had tried it without any such address, for agreement 29. Each custodian imported the
job's files by hand, and [deposited](https://stellar.expert/explorer/testnet/tx/80af19f815f7f176ba46bd7e57a7937e35f4acfb013aa3f11d432cacd4303b5f)
or confirmed them. That customer got its source as well.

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
| Hides a part of its software in an image | Only official images, by digest: Docker's, and Microsoft's for .NET | build: "only official images with a digest are used" |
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

- The whole workflow has run at GitHub for two small programs of ours only. For
  [seven real programs](RECIPES.md), the run left out the ledger and GitHub's signature.
- No custodian's service has been on the internet for longer than ten minutes, or got more than 5 MB there.
- There was no audit of the contract or of the encryption.
- No vendor, customer or escrow agent has tried it.
- The fees in the README are those of testnet.
