# Handover

**Source-code escrow that proves the source builds.** If a software vendor disappears, its customer
gets source code that is known to build the very program it runs. Until then nobody can read it.

![The page at the end of its story: the vendor has closed, the safe is open, and the customer has the source code. Its program runs again.](docs/page.png)

[Try it in the browser](https://nexbridge-xyz.github.io/handover/) ·
[Film, 3 minutes](https://youtu.be/N44P19fSsAc) ·
[Contract on testnet](https://stellar.expert/explorer/testnet/contract/CDEGWJ27YILBPKFMXCFOZBHA4W6WYQ53KYDUJG7MV42BBPB3R4X4CYCM) ·
[Every claim and how to check it](docs/VERIFICATION.md)

> A prototype on testnet, built in December 2026 for Stellar Hacks: Full Orbit. It is not audited,
> and no vendor, customer or escrow agent uses it yet. Do not put real source code or money in it.

## The problem

When a software vendor goes out of business, nobody can fix the program that its customers run on.
This is not rare. Of the business locations that opened in the US information sector in the year to
March 2016, [30.5%](https://www.bls.gov/bdm/us_age_naics_51_table7.txt) were still open ten years
later.

The usual answer is escrow: an agent keeps the source and releases it under agreed conditions. Two
things are wrong with that.

**Nobody knows whether the deposit builds.** In 2009 the escrow agent Iron Mountain
[reported](https://investors.ironmountain.com/news/news-details/2009/Results-of-CIO-Survey-Demonstrate-Importance-of-Technology-Escrow-Verification/default.aspx)
that 66% of deposits were incomplete. Agents offer tests for this:
[Escode's](https://www.escode.com/software-escrow/depositing-documentation/) consultants witness or
repeat the build, and [Codekeeper](https://codekeeper.co/pricing) rebuilds a deposit up to four times
a year in its plan for $419 a month. But the tester has to see the source, and a release that came
after the last test has not been tested.

**Everything hangs on the agent.** It can read the source, it has to notice that the vendor is gone,
and it has to act.

## What Handover does

![The source code is drawn as a blueprint. The vendor has it. GitHub's machine, unplugged from the network, builds the program from it. A vault with two keyholes keeps it: you hold one key, and three custodians hold the pieces of the other. Under the street, a contract on Stellar holds the money, the clock and the rules.](web/public/how-it-works.png)

- **Every release is built before it is locked away.** The vendor adds one job to its release
  pipeline. On GitHub's machine the job packs the source, builds the program from that pack alone
  without a network, encrypts the pack, and has GitHub sign a statement about all of it. No person
  reads the source. The build has been tried with
  [real programs in seven languages](docs/RECIPES.md), among them a core banking system with 1.4
  million lines.
- **The vendor is paid for the proof.** Custodians check GitHub's signature and their own share of the
  key. Once enough of them have confirmed on chain, the contract pays the vendor.
- **It takes two keys to read the source**, as with a safe-deposit box. The customer holds one. The
  other is split among the custodians, for example so that any two of three can restore it. All
  custodians together cannot read the source, and neither can the customer alone.
- **The clock runs on the ledger.** If the vendor misses a check-in, the customer asks for the source.
  If the vendor does not answer in time, the contract opens the release and pays the custodians for
  genuine shares. An arbiter, such as a law firm, can also order it.
- **The customer can rely on it every day.** `check` fails unless the source of the very file that is
  about to be installed is in escrow. A proof for auditors shows what was built, and nothing of the
  source.
- **The shares are sealed for decades.** They lie on a public ledger, where anyone can copy them today
  and wait for a quantum computer. They are sealed with ML-KEM-768 and X25519 together.

## What is new

Escrow is old, and so are the parts of Handover: secret sharing, encryption, signed builds. New is
what they do together.

| | Escrow with an agent | Handover |
| --- | --- | --- |
| Does the source build? | Somebody tests some of the deposits, for an extra fee. | Every release is built first. The vendor is paid for the proof, not for the deposit. |
| Who can read it before a release? | The agent, and whoever tests it. | No person. Even all custodians together cannot open it. |
| Who notices that the vendor is gone? | The agent has to find out, and to act. | A clock in a contract whose rules nobody can change. |
| Is the source of the very file that I run in there? | Ask the agent. | `check` tells, on any day. |

## Who it is for

| Who | Why |
| --- | --- |
| **Customers** that depend on a small vendor | Some must have this. India's central bank tells [payment system operators](https://www.rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=13751) (paragraph 17c) to get the source of every critical application that they buy, or to put it in escrow. The same goes for [larger non-bank lenders](https://www.rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=13592) (paragraph 105), who may also protect themselves in another way, and whose escrow must include every update. There were [431](https://rbi.org.in/scripts/PublicationsView.aspx?id=23641) of these lenders in March 2025, some of them exempt. In Malaysia, financial institutions must have the makers of their critical systems ensure that the [source stays accessible](https://www.bnm.gov.my/documents/20124/938039/pd-rmit-sep26.pdf) (paragraph 10.12c). Singapore's [guidelines](https://www.mas.gov.sg/-/media/mas/regulations-and-financial-stability/regulatory-and-supervisory-framework/risk-management/trm-guidelines-18-january-2021.pdf) tell them to assess whether an escrow should be in place (paragraph 5.3.4). |
| **Vendors** that want to win such customers | One job in the pipeline, which needs no wallet and no secret. The customer pays for it, and nobody sees the source. |
| **Escrow agents, law firms, auditors** | They act as custodian or arbiter. A small program does a custodian's work and is paid for each release. |

## How to run

Needs [Node.js](https://nodejs.org) 22.12 or later, and nothing else. Every party is played by a new
testnet account, so there is nothing to configure.

```sh
npm ci
npm run demo
```

This takes two to three minutes and links every transaction. A vendor deposits a release and is
paid, misses a check-in but answers in time, and then goes silent for good. A custodian goes offline
as well. The customer still opens the source and builds the very program that it runs.

On the way, six things are tried that must fail: a changed program, a forged statement, all
custodians together, an attacker who has every X25519 key, a vendor who answers too late, and a
custodian who wants to be paid for a share that it made up.

| Command | What it does |
| --- | --- |
| `npm run demo -- --docker` | the same, with the builds in a container without a network, like on GitHub |
| `npm run web` | the same in your browser |
| `npm run demo -- --github you/handover` | the same, but your fork's workflow builds and GitHub signs; needs the [GitHub CLI](https://cli.github.com) 2.87 or later |
| `npm run verify` | checks what this README claims with testnet; sends nothing |
| `npm run handover -- help` | lists the commands for [your own agreement](#use-it-with-your-own-release) |

### What is real, and what is played

| | `npm run demo` | [The recorded run](docs/VERIFICATION.md#the-recorded-run) | Your own release |
| --- | --- | --- | --- |
| Contract and payments | Stellar testnet | Stellar testnet | Stellar testnet |
| Encryption, custodians' services, every check | the code in `src` | the same code | the same code |
| Build | on your computer | on GitHub's machine | on GitHub's machine |
| Signature under the build's statement | by a stand-in for GitHub | by GitHub | by GitHub |
| Parties | all played by the demo | all played by the demo | separate people with separate keys |
| Check-in and answer periods | 20 seconds each | 20 seconds each | for example 30 and 14 days |

### Open the recorded deposit yourself

The customer of the recorded run was made up, so its key is
[in this repository](docs/recorded-run), next to the encrypted source and the proof for the auditor.
Two buttons on the [details page](https://nexbridge-xyz.github.io/handover/details.html) use them. The same on your computer:

```sh
npm run handover -- audit docs/recorded-run/proof.json          # checks GitHub's signature, and the ledger
export HANDOVER_IDENTITY=docs/recorded-run/customer.identity
npm run handover -- recover 20 source.tar.gz --archive docs/recorded-run/archive
npm run handover -- rebuild source.tar.gz billing-engine.mjs    # needs Docker; prints the same SHA-256
```

## How it works

```mermaid
sequenceDiagram
  participant C as Customer
  participant L as Contract
  participant V as Vendor, with a job on GitHub
  participant K as Custodians
  C->>L: open: terms and money
  V->>L: accept
  V->>V: the job packs the source, builds from the pack, encrypts it
  V->>K: encrypted source, sealed shares, signed statement
  K->>L: deposit and confirm
  L->>V: pays the vendor, and the custodians
  Note over C,V: the vendor misses a check-in
  C->>L: request_release
  Note over L,V: no answer in time
  K->>L: hand_over: a genuine share each
  C->>C: opens the source and builds it
```

### The contract

[contracts/handover](contracts/handover/src/lib.rs) has no owner, no way to upgrade it, and no key
that opens anything.

| Function | Who | What it checks |
| --- | --- | --- |
| `open` | customer | 2 to 7 custodians, none of them a party, and a threshold of at least 2. Takes the money for fees and for a release. |
| `accept` | vendor | The vendor signs the exact terms. |
| `deposit` | custodian | A share for each custodian and a part for the customer, all sealed to the keys that they have now. Counts as this custodian's confirmation. |
| `confirm` | custodian | Each custodian once. The confirmation that reaches the threshold pays the vendor and the custodians, at most once per fee period. |
| `check_in` | vendor | Cancels a pending request. |
| `request_release` | customer | The vendor's check-in is overdue. The vendor now has a fixed time to answer. |
| `order_release` | arbiter | Opens the release at once, for cases that a missed check-in does not show, such as a bankrupt vendor whose script still checks in. |
| `hand_over` | custodian | The release is open, and SHA-256 of the share is the commitment in the deposit. Pays for genuine shares, up to the threshold. |
| `replace_profile` | everyone | An ML-DSA-65 signature by the key that is being replaced. |

`publish_profile`, `fund`, `withdraw`, `close` and `request_version` do what they say. If an account
cannot receive a payment, the others are still paid.

### The encryption

| What | How |
| --- | --- |
| The source | AES-256-GCM. Its key comes from HKDF-SHA256 over two secrets, one for the custodians and one for the customer. The encrypted file stays with the custodians, and its SHA-256 is on the ledger. |
| The custodians' secret | Shamir's secret sharing, with a [library](https://github.com/privy-io/shamir-secret-sharing) that Cure53 and Zellic audited. SHA-256 of each share is on the ledger. |
| Each share, and the customer's part | X-Wing (ML-KEM-768 with X25519), HKDF-SHA256, AES-256-GCM. Bound to network, contract, agreement, archive and holder, so that it opens nowhere else. The [library](https://github.com/paulmillr/noble-post-quantum) has no independent audit yet. |
| A party's published keys | Whoever could replace them could read what is sealed from then on. The contract therefore wants a signature with ML-DSA-65, which it can check since Protocol 30. |

After a release the custodians' shares are public. The source is then protected by the customer's
part alone, which only the customer can open.

### What GitHub's signature proves

GitHub gives a job a signed token, which names the vendor's repository, the workflow that runs, and
the workflow's commit. The job chooses one field of the token itself. Handover puts the hash of its
statement there, so GitHub's signature covers the statement: which archive, which commit, which build
command, which image, and the SHA-256 of the program that came out.

A custodian confirms only if

- GitHub signed the token, for the repository and the workflow commit that the terms name,
- the job ran on a machine of GitHub's, within a week before the deposit,
- the statement is about this very deposit, with these sealed shares, and
- its own share opens and matches the commitment.

Everyone can read [the workflow](.github/workflows/deposit.yml) at the commit that the terms name. The
vendor chooses only its input. The vendor's commands run in a
[Docker Official Image](https://hub.docker.com/search?badges=official) or in Microsoft's for .NET,
given by its digest, so nothing can hide in an image of the vendor's own.

GitHub's [artifact attestations](https://docs.github.com/en/actions/concepts/security/artifact-attestations)
are made for this too, but a private repository needs GitHub Enterprise Cloud for them. The token
works on every plan.

### What it uses of Stellar

The payment, the proof and the clock have to be in one place that none of the parties runs. The
vendor is paid at the moment when the last confirmation arrives. A missed check-in is a fact that
nobody has to report and nobody can deny. An auditor can check a deposit without asking anyone.

| From Stellar | What for |
| --- | --- |
| A contract without an owner or an upgrade | It holds the money, and pays by the terms that customer and vendor signed. |
| Stellar's assets | The fees. The terms name the token, for example USDC. |
| The ledger's time | Check-ins, the time to answer, and fee periods. |
| SHA-256 in the contract | A custodian is paid only for the very share that it was given. |
| ML-DSA-65 in the contract, since Protocol 30 | Nobody replaces a party's published keys without its post-quantum signature. |

### Stellar's quantum plan, and what this adds

Stellar's [Quantum Preparedness
Plan](https://stellar.org/blog/foundation-news/introducing-the-quantum-preparedness-plan) is about
signatures, that is, about who may act. Contracts can check ML-DSA since this year, and accounts are to
follow in 2027. The plan does not deal with what has to stay secret on a public ledger. A signature has
to be safe on the day when it is checked, but a secret for as long as somebody keeps a copy. Handover
uses Stellar's part for the parties' keys, and adds the other part: secrecy, with ML-KEM-768 and X25519.

## Use it with your own release

Everything runs on testnet. We followed these steps ourselves on 28 December 2026, for
[a private repository in another GitHub account](docs/VERIFICATION.md#from-another-repository), with the
customer and two custodians on machines of their own.

Each party keeps its Stellar key in `HANDOVER_SECRET`. The customer and the custodians also need an
identity file with their post-quantum keys:

```sh
npm run handover -- keygen                                  # writes handover.identity; back it up
npm run handover -- publish                                 # the customer
npm run handover -- publish https://custodian.example.com   # a custodian, with its service
```

**The customer** fills in [the terms](docs/terms.example.json), and proposes them with money for two
yearly fees. The terms name the vendor's repository by its number, which
`gh api repos/<owner>/<name> --jq .id` tells the vendor.

```sh
npm run handover -- open terms.json 20400000000
```

**The vendor** accepts, and adds a job to its release workflow. The commit is the one that the terms
name.

```sh
npm run handover -- accept 12 terms.json
```

```yaml
on:
  push:
    tags: ["v*"]
jobs:
  escrow:
    uses: nexbridge-xyz/handover/.github/workflows/deposit.yml@<commit>
    permissions:
      contents: read
      id-token: write
    with:
      agreement: 12
      image: node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400
      prepare: npm ci          # may use the network
      build: npm run build     # may not
      artifact: dist/app.mjs   # the file to ship; the job keeps it as software-12
```

[example-release.yml](.github/workflows/example-release.yml) does this for the example in this
repository, and then ships the file as a release on GitHub. [Recipes](docs/RECIPES.md) for Java, C#,
Go, Python, TypeScript, Rust and C show what to write for `image`, `prepare`, `build` and `artifact`.
A vendor with several customers uses a matrix of agreement numbers. The vendor also has to run
`check-in 12` from time to time, because a deposit does not count as one.

**A custodian** runs a service, behind a web server that adds https. The service checks and confirms
deposits, keeps the encrypted files, and hands over its share when the contract has opened a release.

```sh
npm run handover -- serve 12 --port 8080 --files /srv/handover
```

For a first try, [Cloudflare's tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)
can be that web server. `cloudflared tunnel --url http://127.0.0.1:8080` prints a temporary https address
to `publish`, and needs no account. We used it too.

A custodian without a service can `import` the job's artifact `handover-deposit-12`, and run `serve` on
its own computer when a release has opened, to hand over its share. At least one custodian needs a
service, because `check` and `prove` get GitHub's statement from there. The vendor can also ship the
encrypted files with each release, as the example does, so that the customer has the source for
`recover --archive`. They are of no use without the keys.

**The customer** checks each file before it installs it, and has a daily job that tells what is due:

```sh
npm run handover -- check 12 app.mjs           # fails unless the source of this file is in escrow
npm run handover -- due 12                     # fails if somebody has to act within 7 days
npm run handover -- prove 12 3 proof.json      # a proof of deposit 3 for the auditor
```

**An auditor** needs neither a key nor an account:

```sh
npm run handover -- audit proof.json app.mjs
```

**When the vendor is gone**, the customer asks for the source, and gets it after the answer period:

```sh
npm run handover -- request 12
npm run handover -- recover 12 source.tar.gz    # --archive <file> if you have the encrypted source
npm run handover -- rebuild source.tar.gz app.mjs
```

### What it costs

Network fees in the recorded run, in XLM. Most of it is rent for about 60 days on the ledger. A
custodian pays for its own transactions, so its fee has to cover them.

| Publish keys | Open | Deposit | Confirm | Hand over a share | Everything else |
| --- | --- | --- | --- | --- | --- |
| 2.9 | 1.1 | 4.9 | 0.04 | 0.2 | below 0.001 |

## Limits

What you have to trust:

- **GitHub**, for the build and for its signature. GitHub signs with RSA and Stellar accounts with
  Ed25519, so both have to change before quantum computers can forge signatures. The secrecy of
  deposits does not depend on either.
- **The custodians not to act too early.** If enough of them publish their shares before the contract
  allows it, the customer can read the source. Choose custodians that have no reason to do this
  together, and sign a contract with them.
- **The RPC server** that a party uses. A lying one could make custodians publish their shares too
  early.
- **The first publication of a party's keys.** Compare them over another channel.

What a deposit does not show:

- **A vendor can commit a finished program and have the build copy it.** The statement counts lines of
  text and binary files, separately for what was committed and what `prepare` fetched. This gives such
  a vendor away, but no program judges it.
- **The image is named, not kept.** Save a copy with `docker save`.
- Organisations on GitHub's paid plans can set up larger runners with images of their own. We have not
  found out whether such a runner can take the name of the standard one. The token would not tell.
- Submodules, Git LFS and dependencies from private servers are not supported yet.

What can go wrong:

- **A vendor that forgets** to check in and also to answer the request loses its secret. Set long
  periods.
- **Lost keys lose the source**: the customer's, or those of too many custodians. Custodians cannot be
  replaced within an agreement.
- **A stolen customer key** opens the source once a release has made the custodians' shares public,
  even if the customer has replaced the key after the deposit was made.
- **The customer can close the agreement** at any time and take back the money that is left.
- Ledger entries are archived after about 60 days, unless they are extended. A check-in does this for
  the agreement and its protected deposit. An archived entry can be restored for a fee.
- Archives are encrypted in memory and may have up to 1 GiB.

## Related work

- [Conditional Sealing](https://github.com/simbal21/conditional-sealing) splits a key, seals the shares
  with ML-KEM-768 and X25519, and releases them on a condition on chain. Its author retired it and
  published why: no clean fit among 157 candidate customers and uses. Handover starts from a duty that
  a regulator already imposes, and adds the proof that the deposit builds.
- [CabinetPass escrow](https://github.com/CodeBreaker444/cabinetpass-escrow) is one vendor's public
  repository of encrypted deposits, which GitHub Actions decrypts and builds with a key that is stored
  there. Handover keeps no key at GitHub, and ties the build to the payment.
- [CodeSafe](https://github.com/sharmaanika0010-droid/CodeSafe) is a student project for source-code
  escrow on a local Ethereum chain, with a heartbeat and a single vault for the key.
- [Lattice Will](https://github.com/Afar88/lattice-will), also in this hackathon, leaves letters and
  funds to heirs, sealed with ML-KEM-768.

## Development

[AGENTS.md](AGENTS.md) has the commands, a map of the code and its rules.
[docs/VERIFICATION.md](docs/VERIFICATION.md) lists each attack with the test that tries it.

Apache-2.0. Made by NexBridge Inc., a Tokyo startup building blockchain infrastructure for licensed
financial institutions.
