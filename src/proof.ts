// Lets an auditor check an escrow that it has no part in. A proof opens the
// evidence of one deposit, and nothing of the source.
import { fromBase64, fromHex } from "./bytes";
import { VerificationError } from "./envelope";
import { isProtected, type Agreement, type Deposit, type Escrow } from "./escrow";
import { GITHUB, verifyConfirmed, type Checked, type Issuer } from "./evidence";

export interface Proof {
  agreement: number;
  deposit: number;
  /** The encrypted evidence, as the custodians keep it. In base64. */
  evidence: string;
  /** Opens the evidence. In hex. */
  evidence_key: string;
}

export interface Audit extends Checked {
  agreement: Agreement;
  deposit: Deposit;
}

/** Compares a proof with the ledger. Throws the first thing that is wrong. */
export async function checkProof(
  escrow: Escrow,
  proof: Proof,
  issuer: Issuer = GITHUB,
): Promise<Audit> {
  const [agreement, deposit] = await Promise.all([
    escrow.agreement(proof.agreement),
    escrow.deposited(proof.agreement, proof.deposit),
  ]);
  const { terms } = agreement;
  if (!isProtected(deposit, terms)) {
    throw new VerificationError("Not enough custodians have confirmed this deposit");
  }
  const expected = {
    place: escrow.place(proof.agreement),
    origin: terms.origin,
    sealed: deposit,
    time: Number(deposit.deposited_at),
  };
  const [evidence, key] = [fromBase64(proof.evidence), fromHex(proof.evidence_key)];
  return { agreement, deposit, ...(await verifyConfirmed(evidence, key, expected, issuer)) };
}
