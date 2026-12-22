# Handover

Source-code escrow on Stellar. If a software vendor disappears, its customer gets the source code.
Until then nobody can read it.

A company that runs on a small vendor's software has a problem the day that vendor goes bankrupt:
nobody can fix or maintain it. The usual answer is escrow, where a third party keeps the source and
releases it under agreed conditions. [Codekeeper](https://codekeeper.co/pricing), for example,
charges from $189 a month for each application. The customer has to trust that agent to keep the
source secret, to notice when the vendor is gone, and to act.

Handover divides that trust:

- The vendor encrypts each release under a new key and splits the key among several custodians, so
  that any two of three (or another number you choose) can open it and one alone cannot.
- A Soroban contract records the agreement, pays the vendor for deposits that the custodians
  confirmed, and decides when the custodians may hand their shares to the customer.
- The shares are sealed with post-quantum encryption, because they stay on a public ledger for years.

**Who it is for:** banks and other companies that buy critical software from small vendors, vendors
who need to win those customers, and escrow agents, who can act as custodian or arbiter.

**Status:** a prototype on testnet, built for Stellar Hacks: Full Orbit. Not audited. Do not put real
source code or money in it.

## Run it

Needs Node 22.12 or later. Nothing to configure; the demo makes throwaway testnet accounts.

```sh
npm ci && npm run demo
```

It takes about two minutes and prints a link for every transaction. A vendor deposits a release, is
paid, misses a check-in but answers in time, then goes silent for good. One custodian is unreachable
too. The customer still recovers the source, and the demo compares it with the original.

`npm run web` shows the same story in the browser, next to the file as the customer sees it.

[docs/evidence.json](docs/evidence.json) is a recorded run. The contract on testnet is
[`CAHH7RVRGO6JSQB3XCZJZZBVFIK5V7K6OJVPMYU5OQAU3UOGAABSDEZV`](https://stellar.expert/explorer/testnet/contract/CAHH7RVRGO6JSQB3XCZJZZBVFIK5V7K6OJVPMYU5OQAU3UOGAABSDEZV).
Some transactions from that run:

| What happened | Transaction |
| --- | --- |
| The vendor encrypted release 1.0.0 and deposited three sealed shares | [e7ad93fd21…](https://stellar.expert/explorer/testnet/tx/e7ad93fd21b2a0b0fc482e1555068c832643ec9a9faa5442f316b6ec5638dcbe) |
| Custodian 2 confirmed, so the vendor was paid 100 XLM | [4ce4c4f9cc…](https://stellar.expert/explorer/testnet/tx/4ce4c4f9cc33c359896f11e62686fa482ce322aa7b044feffda2090856845647) |
| The vendor answered in time, which cancelled the request | [044f1775b5…](https://stellar.expert/explorer/testnet/tx/044f1775b5aa31a22231bec2f4c561d4788cb21b5aa07249be0f695cf4ad25cc) |
| The vendor went silent again; the customer asked again | [229cea8afb…](https://stellar.expert/explorer/testnet/tx/229cea8afbe9b035fbe473d59939f8caef9a939cde5a2e200e393d807ab99d8e) |
| Custodian 1 sealed its share to the customer | [0f08943b79…](https://stellar.expert/explorer/testnet/tx/0f08943b7979e7a0bb448156b1e6e19d7ab752a5c8c51a6bdd50a24d18445e65) |
| Custodian 3 sealed its share to the customer | [6eaed0eef5…](https://stellar.expert/explorer/testnet/tx/6eaed0eef5d10ad0ab3c189d4c88a9758f4dce4c398a1360625b00a0420ea71e) |

## How it works

| Step | Who | What the contract checks |
| --- | --- | --- |
| `open` | Customer | 2 to 7 custodians, none of them a party, and a threshold of at least 2. Takes the maintenance money and the custodians' fees for a release. |
| `deposit` | Vendor | One share for each custodian, sealed to the key that custodian has now. Sets a fee aside if one is due. |
| `confirm` | Custodians | Each custodian once. The confirmation that reaches the threshold pays the vendor and the custodians who confirmed. |
| `check_in` | Vendor | Cancels a pending request. A deposit counts as a check-in. |
| `request_release` | Customer | The vendor's check-in is overdue. The vendor now has a fixed time to answer. |
| `order_release` | Arbiter | Opens the release at once, for cases a missed check-in does not show, such as a bankrupt vendor whose script still checks in. |
| `hand_over` | Custodians | The release is open and the share is sealed to the customer's current key. Pays the custodians, up to the threshold. |

The contract has no owner, no upgrade function and no key that opens anything.

### Encryption

| What | How |
| --- | --- |
| The source | AES-256-GCM under a new random key for each release. The encrypted file is kept off chain; its SHA-256 is on chain. |
| That key | Shamir's secret sharing ([audited library by Privy](https://github.com/privy-io/shamir-secret-sharing)) |
| Each share | X-Wing (ML-KEM-768 with X25519), HKDF-SHA256, AES-256-GCM. 1,169 bytes sealed. Bound to its network, contract, agreement, deposit, custodian and reader. |

A share's SHA-256 is published with the deposit. A custodian uses it to check what the vendor sent,
and the customer to check what the custodian passed on.

### Why post-quantum

A sealed share is public from the day of the deposit, and an escrow agreement can run for many years.
With classical key exchange alone, anyone could copy the shares now and open them once a large
quantum computer exists. ML-KEM-768 (FIPS 203) is meant to withstand that. X25519 stays in the mix so
that a flaw found in ML-KEM alone does not open the shares either.

Only the encryption is post-quantum. The parties sign with ordinary Stellar accounts. A forged
signature is a problem from the day it becomes possible; it does not expose what was sealed before.

## Use it with your own release

Each party runs its own commands with its own Stellar key in `HANDOVER_SECRET`. Testnet only.

```sh
npm run handover -- help

# Customer and custodians, once
npm run handover -- keygen && npm run handover -- publish-key

# Customer: fill in docs/terms.example.json first
npm run handover -- open terms.json 50000000000

# Vendor, for each release
git archive --format=tar.gz -o source.tar.gz v1.0.0
npm run handover -- deposit 1 v1.0.0 source.tar.gz source.enc https://example.com/source.enc

# Each custodian, with its copy of source.enc
npm run handover -- confirm 1 source.enc

# When the release is open: each custodian, then the customer
npm run handover -- hand-over 1
npm run handover -- recover 1 source.enc source.tar.gz
```

Customer and custodians should each keep a copy of the encrypted file. It is useless without the
shares, and the shares are useless without it.

## Limits

- **Nobody checks what is inside.** Custodians confirm that their share and the file match the
  deposit. They cannot see whether the file holds working source code, because then they could read
  it. A vendor could deposit the wrong thing. Escrow agents solve this with a supervised build, which
  is not part of this prototype.
- **Colluding custodians can open the source.** As many as the threshold can do it at any time, off
  chain. The contract says when they should act; it cannot stop them. Choose custodians that have no
  reason to work together, and sign a contract with them.
- **Too many lost custodians lose the source.** If fewer than the threshold still have their keys,
  the deposit cannot be opened. Custodians are fixed when an agreement is opened. One that replaces
  its key can open new deposits with it, but needs the old key for the old ones.
- **The contract cannot tell absent from forgetful.** A vendor that forgets both to check in and to
  answer a request loses its secret. Set long periods.
- **The customer can close the agreement** and take its money back, including a fee set aside for a
  deposit that is not confirmed yet.
- **A share that was handed over is no longer secret from the customer.** What the customer may do
  with the source is a matter for the licence, not for this contract.
- **The parties trust the RPC server they use** to report keys and the state of the agreement.
- **Ledger entries expire** after about 60 days without a write and then have to be restored, for a
  fee. Check-ins extend the entries of the agreement and its protected deposit.
- The archive is encrypted in memory in one piece, so it has to fit.

No vendor, customer or escrow agent has used this yet.

## Related work

- [Conditional Sealing](https://github.com/simbal21/conditional-sealing) also split a key and sealed
  the shares with ML-KEM-768 and X25519, to be released on a condition checked on chain. Its author
  retired it after finding no clean fit among 157 candidate customers and uses, and published why.
  It aimed to remove the escrow agent. Handover gives agents and their customers a way to share the
  work, and ties the vendor's fee to deposits that were confirmed.
- [CodeSafe](https://github.com/sharmaanika0010-droid/CodeSafe) is a student project for source-code
  escrow on a local Ethereum chain, with a heartbeat and a single key vault.
- [Lattice Will](https://github.com/Afar88/lattice-will), also in this hackathon, leaves
  ML-KEM-768-sealed letters and funds to heirs.

## Development

```sh
cargo test                # 18 contract tests
npm test                  # 6 encryption tests
npm run typecheck
npm run build:contract    # needs Stellar CLI 30.0.1; rebuilds wasm/handover.wasm
npm run bindings          # regenerates src/generated/contract.ts
```

| Path | What |
| --- | --- |
| `contracts/handover` | The contract |
| `src/envelope.ts` | Encryption |
| `src/escrow.ts` | What each party does |
| `src/scenario.ts` | The demo's story, shared by the terminal and the web page |
| `src/cli/main.ts` | The command line |

## Licence

Apache-2.0. Made by NexBridge Inc., a Tokyo startup building blockchain infrastructure for licensed
financial institutions.
