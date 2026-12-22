// What the customer does: check that the software it runs is covered, and open
// the source when the release has come.
import { sameBytes, sha256, sha256Hex, toHex, type Bytes } from "./bytes";
import { open, unlockArchive, type SealContext } from "./envelope";
import { isProtected, type Deposit, type Escrow, type Terms } from "./escrow";
import {
  GITHUB,
  readStatement,
  UnknownKeyError,
  verifyEvidence,
  type Issuer,
  type Statement,
} from "./evidence";
import type { Identity } from "./identity";
import { openKeyPart } from "./release";
import { downloadFromAny, HTTP, type Transport } from "./transport";

export interface Coverage {
  number: number;
  deposit: Deposit;
  statement: Statement;
  /** False if the issuer no longer publishes the key that signed the statement. */
  signatureChecked: boolean;
}

export class Customer {
  constructor(
    private readonly escrow: Escrow,
    private readonly identity: Identity,
    private readonly issuer: Issuer = GITHUB,
    private readonly transport: Transport = HTTP,
  ) {}

  /** Finds the protected deposit that this very file was built from. */
  async findDeposit(id: number, software: Uint8Array): Promise<Coverage | undefined> {
    const { deposits, terms } = await this.escrow.agreement(id);
    const hash = await sha256Hex(software);
    for (let number = deposits; number > 0; number--) {
      const deposit = await this.escrow.deposited(id, number);
      if (!isProtected(deposit, terms)) continue;
      const checked = await this.statement(id, terms, deposit);
      if (checked.statement.artifact.sha256 === hash) return { number, deposit, ...checked };
    }
    return undefined;
  }

  /** Opens the requested deposit with the shares that have been handed over. */
  async recover(id: number): Promise<Bytes> {
    const { requested: number, terms } = await this.escrow.agreement(id);
    if (!number) throw new Error("No release has been requested");
    const deposit = await this.escrow.deposited(id, number);
    const handedShares = await Promise.all(
      terms.custodians.map((custodian) => this.handedShare(id, number, terms, deposit, custodian)),
    );
    const shares = handedShares.filter((share) => share !== undefined);
    if (shares.length < terms.threshold) {
      throw new Error(`${shares.length} of the ${terms.threshold} shares it takes have arrived`);
    }
    const { part } = await this.openOwnPart(id, terms, deposit);
    const archive = await this.download(terms, toHex(deposit.release.archive_hash));
    return unlockArchive(archive, shares, part);
  }

  private async statement(
    id: number,
    terms: Terms,
    deposit: Deposit,
  ): Promise<{ statement: Statement; signatureChecked: boolean }> {
    const { evidenceKey } = await this.openOwnPart(id, terms, deposit);
    const file = await this.download(terms, toHex(deposit.release.evidence_hash));
    const expected = {
      place: this.escrow.place(id),
      origin: terms.origin,
      sealed: deposit,
      time: Number(deposit.deposited_at),
    };
    try {
      const statement = await verifyEvidence(file, evidenceKey, expected, this.issuer);
      return { statement, signatureChecked: true };
    } catch (error) {
      if (!(error instanceof UnknownKeyError)) throw error;
      const statement = await readStatement(file, evidenceKey, expected);
      return { statement, signatureChecked: false };
    }
  }

  /** A custodian that sent something else must not spoil the others' shares. */
  private async handedShare(
    id: number,
    number: number,
    terms: Terms,
    deposit: Deposit,
    custodian: string,
  ): Promise<Bytes | undefined> {
    const sealed = await this.escrow.handedShare(id, number, custodian);
    if (!sealed) return undefined;
    try {
      const { secretKey } = await this.identity.encryptionKey(sealed.key_id);
      const context = this.context(id, terms, deposit, custodian);
      const share = await open(sealed.data, secretKey, context);
      const { commitment } = deposit.shares[terms.custodians.indexOf(custodian)]!;
      return sameBytes(commitment, await sha256(share)) ? share : undefined;
    } catch {
      return undefined;
    }
  }

  private openOwnPart(id: number, terms: Terms, deposit: Deposit) {
    const context = this.context(id, terms, deposit, terms.customer);
    return openKeyPart(deposit.customer_part, this.identity, context);
  }

  private context(id: number, terms: Terms, deposit: Deposit, holder: string): SealContext {
    const archive = toHex(deposit.release.archive_hash);
    return { ...this.escrow.place(id), archive, holder, reader: terms.customer };
  }

  private async download(terms: Terms, hash: string): Promise<Uint8Array> {
    return downloadFromAny(this.transport, await this.escrow.services(terms.custodians), hash);
  }
}
