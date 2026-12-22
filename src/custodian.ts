// What a custodian does. Its service runs this without anyone's help.
import { Buffer } from "buffer";

import { sameBytes, sha256, toHex, type Bytes } from "./bytes";
import { seal, VerificationError } from "./envelope";
import { ContractRefusal, Stage, type Deposit, type Escrow, type Terms } from "./escrow";
import {
  GITHUB,
  releaseHash,
  verifyEvidence,
  type Issuer,
  type SealedRelease,
} from "./evidence";
import type { FileStore } from "./files";
import type { Identity } from "./identity";
import { openKeyPart, type Bundle } from "./release";
import { downloadFromAny, HTTP, type Transport } from "./transport";

/** The custodians step in one after the other, this many milliseconds apart. */
const PATIENCE = 20_000;

/** Something that a custodian did, or refused to do. */
export interface Deed {
  kind: "deposited" | "confirmed" | "handed over" | "refused";
  agreement: number;
  version: string;
  /** Number of the deposit, if the release got that far. */
  deposit?: number;
  /** Hash of the transaction, if there was one. */
  transaction?: string;
  /** Why the custodian refused. */
  reason?: string;
}

/** Says what a custodian did, for a sentence that starts with its name. */
export function describeDeed({ kind, deposit, version }: Deed): string {
  switch (kind) {
    case "deposited":
      return `puts release ${version} on the ledger as deposit ${deposit}`;
    case "confirmed":
      return `checks the statement and its own share, and confirms deposit ${deposit}`;
    case "handed over":
      return `hands its share of deposit ${deposit} over to the customer`;
    case "refused":
      return deposit ? `looks at deposit ${deposit}` : `passes on release ${version}`;
  }
}

export interface CustodianOptions {
  escrow: Escrow;
  identity: Identity;
  files: FileStore;
  /** Agreements that this custodian has agreed to serve. */
  agreements: Iterable<number>;
  issuer?: Issuer;
  transport?: Transport;
  report?: (deed: Deed) => void;
}

export class Custodian {
  readonly files: FileStore;
  readonly agreements: Set<number>;
  private readonly escrow: Escrow;
  private readonly identity: Identity;
  private readonly issuer: Issuer;
  private readonly transport: Transport;
  private readonly report: (deed: Deed) => void;
  /** Releases that the build server sent, by the hash of their archive. */
  private readonly received = new Map<string, { bundle: Bundle; at: number }>();
  /** `agreement/deposit` of the deposits that need no more attention. */
  private readonly settled = new Set<string>();
  /** Hashes of the deposits on the ledger, in order, for each agreement. */
  private readonly onLedger = new Map<number, string[]>();

  constructor(options: CustodianOptions) {
    this.escrow = options.escrow;
    this.identity = options.identity;
    this.files = options.files;
    this.agreements = new Set(options.agreements);
    this.issuer = options.issuer ?? GITHUB;
    this.transport = options.transport ?? HTTP;
    this.report = options.report ?? (() => {});
  }

  /**
   * Takes a release from the vendor's build server. The archive follows as a
   * file. The evidence shows who sent this, so it needs no other proof.
   */
  async receive(bundle: Bundle): Promise<void> {
    const { agreement: id, sealed, evidence } = bundle;
    if (!this.agreements.has(id)) throw new Error(`This custodian does not serve agreement ${id}`);
    const { terms } = await this.escrow.agreement(id);
    await this.verify(id, terms, sealed, evidence, Date.now() / 1000);
    await this.files.save(toHex(sealed.release.evidence_hash), [evidence]);
    this.received.set(toHex(sealed.release.archive_hash), { bundle, at: Date.now() });
  }

  /** Whether an archive with this hash may be sent now. */
  expects(hash: string): boolean {
    return this.received.has(hash);
  }

  /** Does whatever is due in an agreement. May be called again at any time. */
  async tend(id: number): Promise<void> {
    const stage = await this.escrow.stage(id);
    if (stage === Stage.Released) return this.handOver(id);
    if (stage === Stage.Proposed || stage === Stage.Ended) return;
    await this.passOn(id);
    await this.considerDeposits(id);
  }

  /** Puts received releases on the ledger, unless somebody else already did. */
  private async passOn(id: number): Promise<void> {
    const { deposits, terms } = await this.escrow.agreement(id);
    const onLedger = await this.readLedger(id, deposits);
    // The first custodian acts at once. The others wait in case it does not.
    const patience = terms.custodians.indexOf(this.escrow.address) * PATIENCE;
    for (const [archive, { bundle, at }] of this.received) {
      if (bundle.agreement !== id || Date.now() - at < patience) continue;
      if (!onLedger.includes(await releaseHash(bundle.sealed))) {
        if (!(await this.files.has(archive))) continue;
        await this.deposit(bundle);
      }
      this.received.delete(archive);
    }
  }

  private async deposit({ agreement, sealed }: Bundle): Promise<void> {
    const { version } = sealed.release;
    try {
      const { hash: transaction, result: deposit } = await this.escrow.deposit(agreement, sealed);
      this.report({ kind: "deposited", agreement, version, deposit, transaction });
    } catch (error) {
      // For example because another custodian was faster, or because the customer
      // has replaced its key since. Trying again would not help.
      if (!(error instanceof ContractRefusal)) throw error;
      this.report({ kind: "refused", agreement, version, reason: error.message });
    }
  }

  private async readLedger(id: number, deposits: number): Promise<string[]> {
    const known = this.onLedger.get(id) ?? [];
    this.onLedger.set(id, known);
    while (known.length < deposits) {
      known.push(await releaseHash(await this.escrow.deposited(id, known.length + 1)));
    }
    return known;
  }

  private async considerDeposits(id: number): Promise<void> {
    const { deposits, terms } = await this.escrow.agreement(id);
    const problems: string[] = [];
    for (let number = 1; number <= deposits; number++) {
      const key = `${id}/${number}`;
      if (this.settled.has(key)) continue;
      try {
        await this.consider(id, number, terms);
        this.settled.add(key);
      } catch (error) {
        // A deposit whose files are nowhere to be found must not hold up the next.
        problems.push(`Deposit ${number}: ${(error as Error).message}`);
      }
    }
    if (problems.length) throw new Error(problems.join("\n"));
  }

  /** Confirms a deposit, or refuses it for good. Other errors may pass. */
  private async consider(id: number, number: number, terms: Terms): Promise<void> {
    const deposit = await this.escrow.deposited(id, number);
    const { version, archive_hash, evidence_hash } = deposit.release;
    const about = { agreement: id, version, deposit: number };
    const evidence = toHex(evidence_hash);
    const archive = toHex(archive_hash);
    if (deposit.confirmed.includes(this.escrow.address)) {
      // It promised to keep the files. After a loss it gets them from the others.
      await this.obtain(evidence, terms);
      await this.obtain(archive, terms);
      return;
    }
    try {
      await this.obtain(evidence, terms);
      const file = await this.files.read(evidence);
      await this.verify(id, terms, deposit, file, Number(deposit.deposited_at));
    } catch (error) {
      if (!(error instanceof VerificationError)) throw error;
      this.report({ kind: "refused", ...about, reason: error.message });
      return;
    }
    await this.obtain(archive, terms);
    const { hash: transaction } = await this.escrow.confirm(id, number);
    this.report({ kind: "confirmed", ...about, transaction });
  }

  private async handOver(id: number): Promise<void> {
    const { requested: number, terms } = await this.escrow.agreement(id);
    const { address } = this.escrow;
    const { encryption_key } = await this.escrow.profile(terms.customer);
    const keyId = await sha256(encryption_key);
    const earlier = await this.escrow.handedShare(id, number, address);
    if (earlier && sameBytes(earlier.key_id, keyId)) return;
    const deposit = await this.escrow.deposited(id, number);
    const { share } = await this.openShare(id, terms, deposit);
    const context = {
      ...this.escrow.place(id),
      archive: toHex(deposit.release.archive_hash),
      holder: address,
      reader: terms.customer,
    };
    const sealed = {
      key_id: Buffer.from(keyId),
      data: Buffer.from(await seal(share, encryption_key, context)),
    };
    const { hash: transaction } = await this.escrow.handOver(id, number, sealed);
    const { version } = deposit.release;
    this.report({ kind: "handed over", agreement: id, version, deposit: number, transaction });
  }

  /** Checks this custodian's share and the evidence against the deposit. */
  private async verify(
    id: number,
    terms: Terms,
    sealed: SealedRelease,
    evidence: Uint8Array,
    time: number,
  ): Promise<void> {
    const { evidenceKey } = await this.openShare(id, terms, sealed);
    const expected = { place: this.escrow.place(id), origin: terms.origin, sealed, time };
    await verifyEvidence(evidence, evidenceKey, expected, this.issuer);
  }

  private async openShare(
    id: number,
    terms: Terms,
    { release, shares }: Pick<Deposit, "release" | "shares">,
  ): Promise<{ share: Bytes; evidenceKey: Bytes }> {
    const { address } = this.escrow;
    const own = shares[terms.custodians.indexOf(address)];
    if (!own) throw new VerificationError(`${address} has no share in this deposit`);
    const { part: share, evidenceKey } = await openKeyPart(own.sealed, this.identity, {
      ...this.escrow.place(id),
      archive: toHex(release.archive_hash),
      holder: address,
      reader: address,
    });
    if (!sameBytes(own.commitment, await sha256(share))) {
      throw new VerificationError("The share does not match its commitment");
    }
    return { share, evidenceKey };
  }

  /** Gets a file from another custodian if this one does not have it. */
  private async obtain(hash: string, terms: Terms): Promise<void> {
    if (await this.files.has(hash)) return;
    const others = terms.custodians.filter((custodian) => custodian !== this.escrow.address);
    const services = await this.escrow.services(others);
    await this.files.save(hash, [await downloadFromAny(this.transport, services, hash)]);
  }
}
