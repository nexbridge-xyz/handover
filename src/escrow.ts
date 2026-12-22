// The contract, used by one party.
import { Buffer } from "buffer";

import { rpc, type Keypair } from "@stellar/stellar-sdk";
import {
  SentTransaction,
  type AssembledTransaction,
  type Result,
} from "@stellar/stellar-sdk/contract";

import type { AgreementPlace } from "./envelope";
import type { SealedRelease } from "./evidence";
import {
  Client,
  Stage,
  type Agreement,
  type Deposit,
  type Profile,
  type Sealed,
  type Terms,
} from "./generated/contract";
import type { Identity } from "./identity";
import type { Network } from "./networks";

export { Stage, type Agreement, type Deposit, type Profile, type Sealed, type Terms };

/** The contract refused a call and gave its reason. */
export class ContractRefusal extends Error {}

export interface Sent<T> {
  /** The transaction's hash. */
  hash: string;
  result: T;
}

/** Without a signer it can only read. */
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

  place(agreement: number): AgreementPlace {
    const { network, contractId } = this;
    return { networkPassphrase: network.passphrase, contractId, agreement };
  }

  // --- Everyone ---

  /**
   * Publishes this party's keys, or the keys of the next revision if it has
   * published some before. `identity` must have keys for that revision.
   */
  async publishProfile(identity: Identity, service = ""): Promise<Sent<void>> {
    const owner = this.address;
    const current = await this.findProfile(owner);
    if (!current) {
      const profile = identity.profile(1, service);
      return send(() => this.client.publish_profile({ owner, profile }));
    }
    const { contractId } = this;
    const place = { networkPassphrase: this.network.passphrase, contractId, owner };
    const profile = identity.profile(current.revision + 1, service);
    const signature = identity.signProfile(place, profile);
    return send(() => this.client.replace_profile({ owner, profile, signature }));
  }

  // --- Customer ---

  open(terms: Terms, funds: bigint): Promise<Sent<number>> {
    if (!/^[^/@]+\/[^/@]+\/\.github\/workflows\/[^/@]+@[0-9a-f]{40}$/.test(terms.origin.workflow)) {
      throw new Error("The workflow must be pinned to a commit: owner/repository/.github/workflows/file@commit");
    }
    return send(() => this.client.open({ terms, funds }));
  }

  fund(id: number, amount: bigint): Promise<Sent<void>> {
    return send(() => this.client.fund({ from: this.address, id, amount }));
  }

  withdraw(id: number): Promise<Sent<bigint>> {
    return send(() => this.client.withdraw({ id }));
  }

  close(id: number): Promise<Sent<void>> {
    return send(() => this.client.close({ id }));
  }

  requestRelease(id: number, number: number): Promise<Sent<void>> {
    return send(() => this.client.request_release({ id, number }));
  }

  requestVersion(id: number, number: number): Promise<Sent<void>> {
    return send(() => this.client.request_version({ id, number }));
  }

  // --- Vendor ---

  accept(id: number, terms: Terms): Promise<Sent<void>> {
    return send(() => this.client.accept({ id, terms }));
  }

  checkIn(id: number): Promise<Sent<void>> {
    return send(() => this.client.check_in({ id }));
  }

  // --- Vendor or custodian ---

  /** Returns the number of the deposit. */
  deposit(id: number, sealed: SealedRelease): Promise<Sent<number>> {
    const from = this.address;
    return send(() => this.client.deposit({ from, id, ...sealed }));
  }

  // --- Custodian ---

  confirm(id: number, number: number): Promise<Sent<void>> {
    const custodian = this.address;
    return send(() => this.client.confirm({ custodian, id, number }));
  }

  handOver(id: number, number: number, sealed: Sealed): Promise<Sent<void>> {
    const custodian = this.address;
    return send(() => this.client.hand_over({ custodian, id, number, sealed }));
  }

  // --- Arbiter ---

  orderRelease(id: number, number: number): Promise<Sent<void>> {
    return send(() => this.client.order_release({ id, number }));
  }

  // --- Reading ---

  async agreement(id: number): Promise<Agreement> {
    const { result } = await simulate(() => this.client.agreement({ id }));
    if (!result) throw new Error(`There is no agreement ${id}`);
    return result;
  }

  async stage(id: number): Promise<Stage> {
    const { result } = await simulate(() => this.client.stage({ id }));
    if (result === undefined) throw new Error(`There is no agreement ${id}`);
    return result;
  }

  async deposited(id: number, number: number): Promise<Deposit> {
    const { result } = await simulate(() => this.client.get_deposit({ id, number }));
    if (!result) throw new Error(`Agreement ${id} has no deposit ${number}`);
    return result;
  }

  async handedShare(id: number, number: number, custodian: string): Promise<Sealed | undefined> {
    const { result } = await simulate(() => this.client.handed_share({ id, number, custodian }));
    return result ?? undefined;
  }

  async profile(owner: string): Promise<Profile> {
    const profile = await this.findProfile(owner);
    if (!profile) throw new Error(`${owner} has not published its keys`);
    return profile;
  }

  async findProfile(owner: string): Promise<Profile | undefined> {
    return (await simulate(() => this.client.profile({ owner }))).result ?? undefined;
  }

  /** Addresses of the services that these custodians run. */
  async services(custodians: string[]): Promise<string[]> {
    const profiles = await Promise.all(custodians.map((custodian) => this.profile(custodian)));
    return profiles.map(({ service }) => service).filter((service) => service !== "");
  }

  /** Waits until the ledger's clock has passed this time. */
  async waitUntil(time: bigint): Promise<void> {
    const server = new rpc.Server(this.network.rpcUrl);
    let ledger = await server.getLatestLedger();
    while (BigInt(ledger.closeTime) <= time) {
      await pause(2_000);
      ledger = await server.getLatestLedger();
    }
    newestLedger = Math.max(newestLedger, ledger.sequence);
  }
}

/** Whether enough custodians have confirmed a deposit. */
export function isProtected(deposit: Deposit, terms: Terms): boolean {
  return deposit.confirmed.length >= terms.threshold;
}

/**
 * The ledger of the last thing that this program saw happen. The address of a
 * public RPC server can lead to several machines, and one that lags behind would
 * not know of it yet.
 */
let newestLedger = 0;

/** Runs a call on an RPC server without sending it. */
async function simulate<T>(
  call: () => Promise<AssembledTransaction<T>>,
  attempts = 6,
): Promise<AssembledTransaction<T>> {
  try {
    const assembled = await call();
    if (assembled.simulation!.latestLedger >= newestLedger) return assembled;
    throw new Error("The RPC server lags behind");
  } catch (error) {
    if (attempts === 1) throw error;
    await pause(1_500);
  }
  return simulate(call, attempts - 1);
}

/**
 * Sends a call, or throws the contract's reason for refusing it. Two things can
 * go wrong after the contract has agreed: the network is too busy to take the
 * transaction, or somebody else changed the agreement in the same ledger, so
 * that the transaction fails. Neither changes anything, and the call is then
 * prepared again for the new state.
 */
async function send<T>(
  call: () => Promise<AssembledTransaction<Result<T>>>,
  attempts = 4,
): Promise<Sent<T>> {
  const assembled = await simulate(call);
  if (assembled.result.isErr()) throw new ContractRefusal(assembled.result.unwrapErr().message);
  try {
    const sent = await assembled.signAndSend();
    const { hash } = sent.sendTransactionResponse!;
    const response = sent.getTransactionResponse;
    if (response?.status === "SUCCESS") {
      newestLedger = Math.max(newestLedger, response.ledger);
      return { hash, result: sent.result.unwrap() };
    }
    if (attempts === 1) throw new Error(`Transaction ${hash} failed`);
  } catch (error) {
    if (attempts === 1 || !(error instanceof SentTransaction.Errors.SendFailed)) throw error;
    await pause(5_000);
  }
  return send(call, attempts - 1);
}

function pause(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
