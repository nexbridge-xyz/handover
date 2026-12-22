// An agreement and a release for the tests, without a network.
import { Keypair } from "@stellar/stellar-sdk";

import { toHex } from "../src/bytes";
import { Stage, type Agreement, type Deposit, type Escrow, type Terms } from "../src/escrow";
import type { Expected, SealedRelease } from "../src/evidence";
import { Identity } from "../src/identity";
import { TESTNET } from "../src/networks";
import { sealRelease, type Build, type Bundle } from "../src/release";
import { StandInIssuer } from "../src/stand-in";

export const AGREEMENT = 7;
export const COMMIT = "c0ffee".padEnd(40, "0");
export const BUILD: Build = {
  version: "1.4.2",
  commit: "12".repeat(20),
  run: "https://github.com/vendor/software/actions/runs/1",
  recipe: { image: "node:22-alpine", prepare: "", build: "node build.mjs", artifact: "app.mjs" },
  contents: {
    committed: { files: 1, bytes: 26, lines: { ts: 1 }, binary: { files: 0, bytes: 0 } },
    prepared: { files: 0, bytes: 0, lines: {}, binary: { files: 0, bytes: 0 } },
  },
  source: new TextEncoder().encode("export const answer = 42;\n"),
  software: new TextEncoder().encode("var answer = 42;\n"),
};

export interface Party {
  address: string;
  identity: Identity;
  /** Of the profile that it has published. */
  revision: number;
  service: string;
}

function newParty(service = ""): Party {
  const address = Keypair.random().publicKey();
  return { address, identity: Identity.generate(), revision: 1, service };
}

/**
 * What the contract does for custodians and customers, in memory. The contract
 * itself has its own tests, in contracts/handover/src/test.rs.
 */
export class Ledger {
  readonly deposits: Deposit[] = [];
  readonly handedShares = new Map<string, Uint8Array>();
  stage = Stage.AwaitingDeposit;
  requested = 0;

  constructor(
    readonly terms: Terms,
    private readonly parties: Party[],
  ) {}

  /** The contract, used by this address. */
  as(address: string): Escrow {
    const { deposits, handedShares, terms } = this;
    const sent = <T>(result: T) => ({ hash: "transaction", result });
    const contract: Partial<Escrow> = {
      address,
      place: (agreement) => ({
        networkPassphrase: TESTNET.passphrase,
        contractId: "CONTRACT",
        agreement,
      }),
      agreement: async () =>
        ({ terms, deposits: deposits.length, requested: this.requested }) as Agreement,
      stage: async () => this.stage,
      profile: async (owner) => {
        const { identity, revision, service } = this.party(owner);
        return identity.profile(revision, service);
      },
      services: async (custodians) => custodians.map((owner) => this.party(owner).service),
      deposited: async (_, number) => structuredClone(deposits[number - 1]!),
      deposit: async (_, sealed) => sent(this.add(sealed, [address])),
      confirm: async (_, number) => {
        deposits[number - 1]!.confirmed.push(address);
        return sent(undefined);
      },
      handedShare: async (_, number, custodian) => handedShares.get(`${number} ${custodian}`),
      handOver: async (_, number, share) => {
        handedShares.set(`${number} ${address}`, share);
        return sent(undefined);
      },
    };
    return contract as Escrow;
  }

  add(sealed: SealedRelease, confirmed: string[] = []): number {
    const deposited_at = BigInt(Math.floor(Date.now() / 1000));
    return this.deposits.push({ ...sealed, confirmed, deposited_at });
  }

  private party(address: string): Party {
    return this.parties.find((party) => party.address === address)!;
  }
}

export interface Setting {
  terms: Terms;
  ledger: Ledger;
  escrow: Escrow;
  custodians: Party[];
  customer: Party;
  issuer: StandInIssuer;
}

export async function newSetting(): Promise<Setting> {
  const customer = newParty();
  const custodians = ["first", "second", "third"].map(newParty);
  const terms = {
    customer: customer.address,
    custodians: custodians.map(({ address }) => address),
    threshold: 2,
    origin: {
      repository: 1234567n,
      workflow: `owner/handover/.github/workflows/deposit.yml@${COMMIT}`,
    },
  } as Terms;
  const ledger = new Ledger(terms, [customer, ...custodians]);
  const escrow = ledger.as(customer.address);
  return { terms, ledger, escrow, custodians, customer, issuer: await StandInIssuer.create() };
}

/** A release, sealed and signed for like the workflow does. */
export function newRelease(
  { escrow, issuer, terms }: Setting,
  changes: Partial<Build> = {},
): Promise<{ bundle: Bundle; archive: Uint8Array }> {
  return sealRelease(escrow, AGREEMENT, { ...BUILD, ...changes }, (audience) =>
    issuer.sign(issuer.claims(terms.origin, audience)),
  );
}

export function archiveHash({ sealed }: Bundle): string {
  return toHex(sealed.release.archive_hash);
}

export function expectedFrom({ escrow, terms }: Setting, { agreement, sealed }: Bundle): Expected {
  const time = Date.now() / 1000;
  return { place: escrow.place(agreement), origin: terms.origin, sealed, time };
}
