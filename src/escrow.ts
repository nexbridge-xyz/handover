// What each party does, on top of the contract and the encryption.
import { Buffer } from "buffer";

import { Keypair } from "@stellar/stellar-sdk";
import type { AssembledTransaction, Result } from "@stellar/stellar-sdk/contract";

import {
  lockArchive,
  openShare,
  sameBytes,
  sealShare,
  sha256,
  unlockArchive,
  type EncryptionKeypair,
  type ShareContext,
} from "./envelope";
import { Client, Stage, type Agreement, type Deposit, type Terms } from "./generated/contract";
import type { Network } from "./networks";

export { Stage, type Agreement, type Deposit, type Terms };

export interface Sent<T> {
  hash: string;
  result: T;
}

export interface AgreementStatus {
  stage: Stage;
  agreement: Agreement;
  /** The last deposit that enough custodians confirmed. */
  protectedDeposit?: Deposit;
}

/** The contract, used by one party. Without a signer it can only read. */
export class Escrow {
  readonly client: Client;

  constructor(
    readonly network: Network,
    readonly contractId: string,
    readonly signer?: Keypair,
  ) {
    this.client = new Client({
      contractId,
      networkPassphrase: network.passphrase,
      rpcUrl: network.rpcUrl,
      publicKey: signer?.publicKey(),
      signTransaction: signer,
    });
  }

  get address(): string {
    if (!this.signer) throw new Error("This needs a signing key");
    return this.signer.publicKey();
  }

  // --- Everyone ---

  /** Returns the transaction hash. */
  async publishKey(publicKey: Uint8Array): Promise<string> {
    const call = this.client.publish_key({ owner: this.address, key: Buffer.from(publicKey) });
    return (await send(await call)).hash;
  }

  async status(id: number): Promise<AgreementStatus> {
    const agreement = await this.agreement(id);
    const [{ result: stage }, protectedDeposit] = await Promise.all([
      this.client.stage({ id }),
      agreement.protected ? this.deposited(id, agreement.protected) : undefined,
    ]);
    return { stage: stage!, agreement, protectedDeposit };
  }

  // --- Customer ---

  async open(terms: Terms, funds: bigint): Promise<Sent<number>> {
    return sendChecked(() => this.client.open({ terms, funds }));
  }

  async fund(id: number, amount: bigint): Promise<Sent<void>> {
    return sendChecked(() => this.client.fund({ from: this.address, id, amount }));
  }

  async withdraw(id: number): Promise<Sent<bigint>> {
    return sendChecked(() => this.client.withdraw({ id }));
  }

  async close(id: number): Promise<Sent<void>> {
    return sendChecked(() => this.client.close({ id }));
  }

  async requestRelease(id: number): Promise<Sent<void>> {
    return sendChecked(() => this.client.request_release({ id }));
  }

  /** Opens the archive with the shares that custodians have passed on so far. */
  async recover(id: number, archive: Uint8Array, key: EncryptionKeypair): Promise<Uint8Array> {
    const { agreement, protectedDeposit: deposit } = await this.status(id);
    if (!deposit) throw new Error("No deposit is protected");
    await checkHash(archive, deposit.release.archive_hash);
    const { threshold, custodians, customer } = agreement.terms;
    if (agreement.handed_over.length < threshold) {
      throw new Error(`${agreement.handed_over.length} of ${threshold} shares have arrived`);
    }
    const shares: Uint8Array[] = [];
    for (const custodian of agreement.handed_over) {
      const { result: sealed } = await this.client.handed_share({ id, custodian });
      const context = this.context(id, agreement.protected, custodian, customer);
      const commitment = deposit.shares[custodians.indexOf(custodian)]!.commitment;
      // A custodian that sent something else must not spoil the others' shares.
      const share = await openShare(sealed!, key.secretKey, context).catch(() => undefined);
      if (share && sameBytes(commitment, await sha256(share))) shares.push(share);
    }
    if (shares.length < threshold) {
      throw new Error(`Only ${shares.length} of the shares that arrived are valid`);
    }
    return unlockArchive(archive, shares);
  }

  // --- Vendor ---

  /**
   * Encrypts a release, deposits its shares and returns the encrypted archive.
   * `store` must keep the archive where the parties can fetch it, and returns
   * that place. It runs before the deposit is made.
   */
  async deposit(
    id: number,
    version: string,
    content: Uint8Array,
    store: (archive: Uint8Array, hash: string) => Promise<string>,
  ): Promise<Sent<void> & { number: number; archive: Uint8Array }> {
    const { terms, deposits } = await this.agreement(id);
    const number = deposits + 1;
    const { archive, shares } = await lockArchive(content, terms.custodians.length, terms.threshold);
    const sealedShares = await Promise.all(
      terms.custodians.map(async (custodian, i) => {
        const readerKey = await this.encryptionKey(custodian);
        const context = this.context(id, number, custodian, custodian);
        return {
          key_id: Buffer.from(await sha256(readerKey)),
          commitment: Buffer.from(await sha256(shares[i]!)),
          sealed: Buffer.from(await sealShare(shares[i]!, readerKey, context)),
        };
      }),
    );
    const archiveHash = Buffer.from(await sha256(archive));
    const release = {
      version,
      archive_hash: archiveHash,
      archive_uri: await store(archive, archiveHash.toString("hex")),
    };
    const call = () => this.client.deposit({ id, number, release, shares: sealedShares });
    return { ...(await sendChecked(call)), number, archive };
  }

  async checkIn(id: number): Promise<Sent<void>> {
    return sendChecked(() => this.client.check_in({ id }));
  }

  // --- Custodian ---

  /** Checks this custodian's share and the archive, then confirms on chain. */
  async confirm(id: number, archive: Uint8Array, key: EncryptionKeypair): Promise<Sent<void>> {
    const { deposits: number, terms } = await this.agreement(id);
    const deposit = await this.deposited(id, number);
    await checkHash(archive, deposit.release.archive_hash);
    await this.openOwnShare(id, number, terms, deposit, key);
    return sendChecked(() => this.client.confirm({ custodian: this.address, id, number }));
  }

  /** Seals this custodian's share to the customer and passes it on. */
  async handOver(id: number, key: EncryptionKeypair): Promise<Sent<void>> {
    const { stage, agreement, protectedDeposit: deposit } = await this.status(id);
    // Ask first: the share must not leave this machine before the release opens.
    if (stage !== Stage.Released || !deposit) throw new Error("The release is not open");
    const { terms, protected: number } = agreement;
    const share = await this.openOwnShare(id, number, terms, deposit, key);
    const customerKey = await this.encryptionKey(terms.customer);
    const context = this.context(id, number, this.address, terms.customer);
    const key_id = Buffer.from(await sha256(customerKey));
    const sealed = Buffer.from(await sealShare(share, customerKey, context));
    const custodian = this.address;
    return sendChecked(() => this.client.hand_over({ custodian, id, key_id, sealed }));
  }

  // --- Arbiter ---

  async orderRelease(id: number): Promise<Sent<void>> {
    return sendChecked(() => this.client.order_release({ id }));
  }

  // --- Reading ---

  async agreement(id: number): Promise<Agreement> {
    const { result } = await this.client.agreement({ id });
    if (!result) throw new Error(`There is no agreement ${id}`);
    return result;
  }

  async deposited(id: number, number: number): Promise<Deposit> {
    const { result } = await this.client.get_deposit({ id, number });
    if (!result) throw new Error(`Agreement ${id} has no deposit ${number}`);
    return result;
  }

  private async encryptionKey(owner: string): Promise<Uint8Array> {
    const { result } = await this.client.encryption_key({ owner });
    if (!result) throw new Error(`${owner} has not published an encryption key`);
    return result;
  }

  private async openOwnShare(
    id: number,
    number: number,
    terms: Terms,
    deposit: Deposit,
    key: EncryptionKeypair,
  ): Promise<Uint8Array> {
    const own = deposit.shares[terms.custodians.indexOf(this.address)];
    if (!own) throw new Error(`${this.address} is not a custodian of agreement ${id}`);
    const context = this.context(id, number, this.address, this.address);
    const share = await openShare(own.sealed, key.secretKey, context);
    if (!sameBytes(own.commitment, await sha256(share))) {
      throw new Error("The share does not match its commitment");
    }
    return share;
  }

  private context(
    agreement: number,
    deposit: number,
    custodian: string,
    reader: string,
  ): ShareContext {
    return {
      networkPassphrase: this.network.passphrase,
      contractId: this.contractId,
      agreement,
      deposit,
      custodian,
      reader,
    };
  }
}

async function checkHash(archive: Uint8Array, expected: Uint8Array): Promise<void> {
  if (!sameBytes(expected, await sha256(archive))) {
    throw new Error("This archive is not the one that was deposited");
  }
}

/** A transaction that the network ran and that failed. It changed nothing. */
class FailedTransaction extends Error {
  constructor(hash: string) {
    super(`Transaction ${hash} failed. The agreement may have changed just before it. Try again.`);
  }
}

async function send<T>(assembled: AssembledTransaction<T>): Promise<Sent<T>> {
  const sent = await assembled.signAndSend();
  const { hash } = sent.sendTransactionResponse!;
  if (sent.getTransactionResponse?.status !== "SUCCESS") throw new FailedTransaction(hash);
  return { hash, result: sent.result };
}

/**
 * Sends a call, or throws the contract's reason for refusing it. When two
 * custodians act in the same ledger, the second transaction can fail because it
 * was prepared for the state before the first. It is then prepared once more.
 */
async function sendChecked<T>(
  call: () => Promise<AssembledTransaction<Result<T>>>,
  retry = true,
): Promise<Sent<T>> {
  const assembled = await call();
  if (assembled.result.isErr()) throw new Error(assembled.result.unwrapErr().message);
  try {
    const { hash, result } = await send(assembled);
    return { hash, result: result.unwrap() };
  } catch (error) {
    if (retry && error instanceof FailedTransaction) return sendChecked(call, false);
    throw error;
  }
}
