// What the customer does: check that the software it runs is covered, and open
// the source when the release has come.
import { sha256Hex, toBase64, toHex, type Bytes } from "./bytes";
import { unlockArchive, VerificationError } from "./envelope";
import { isProtected, type Deposit, type Escrow, type Terms } from "./escrow";
import { GITHUB, type Issuer } from "./evidence";
import type { Identity } from "./identity";
import { checkProof, type Audit, type Proof } from "./proof";
import { openKeyPart } from "./release";
import { downloadFromAny, HTTP, type Transport } from "./transport";

export interface Coverage extends Audit {
  /** Of the deposit. */
  number: number;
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
    const problems: string[] = [];
    for (let number = deposits; number > 0; number--) {
      if (!isProtected(await this.escrow.deposited(id, number), terms)) continue;
      try {
        const audit = await checkProof(this.escrow, await this.prove(id, number), this.issuer);
        if (audit.statement.artifact.sha256 === hash) return { number, ...audit };
      } catch (error) {
        // Another deposit may still cover the file.
        problems.push(`Deposit ${number} could not be checked: ${(error as Error).message}`);
      }
    }
    if (problems.length) throw new Error(problems.join("\n"));
    return undefined;
  }

  /** What an auditor needs to check a deposit. It shows nothing of the source. */
  async prove(id: number, number: number): Promise<Proof> {
    const { terms } = await this.escrow.agreement(id);
    const deposit = await this.escrow.deposited(id, number);
    const { evidenceKey } = await this.openOwnPart(id, terms, deposit);
    const evidence = await this.download(terms, toHex(deposit.release.evidence_hash));
    return {
      agreement: id,
      deposit: number,
      evidence: toBase64(evidence),
      evidence_key: toHex(evidenceKey),
    };
  }

  /**
   * Opens the requested deposit with the shares that have been handed over. The
   * custodians have the encrypted source, but the customer may have a copy too.
   */
  async recover(id: number, copy?: Uint8Array): Promise<Bytes> {
    const { requested: number, terms } = await this.escrow.agreement(id);
    if (!number) throw new Error("No release has been requested");
    const deposit = await this.escrow.deposited(id, number);
    const handed = await Promise.all(
      terms.custodians.map((custodian) => this.escrow.handedShare(id, number, custodian)),
    );
    // The contract has compared them with their commitments.
    const shares = handed.filter((share) => share !== undefined);
    if (shares.length < terms.threshold) {
      throw new Error(`${shares.length} of the ${terms.threshold} shares it takes have arrived`);
    }
    const { part } = await this.openOwnPart(id, terms, deposit);
    const hash = toHex(deposit.release.archive_hash);
    if (copy && (await sha256Hex(copy)) !== hash) {
      throw new VerificationError(`This is not the encrypted source of deposit ${number}`);
    }
    return unlockArchive(copy ?? (await this.download(terms, hash)), shares, part);
  }

  private openOwnPart(id: number, { customer }: Terms, { customer_part, release }: Deposit) {
    const archive = toHex(release.archive_hash);
    const context = { ...this.escrow.place(id), archive, holder: customer };
    return openKeyPart(customer_part, this.identity, context);
  }

  private async download(terms: Terms, hash: string): Promise<Uint8Array> {
    return downloadFromAny(this.transport, await this.escrow.services(terms.custodians), hash);
  }
}
