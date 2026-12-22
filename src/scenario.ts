// The whole story on testnet, with every party played by a throwaway key.
// Runs in Node (`npm run demo`) and in the browser (`npm run web`).
import { Asset, Keypair, rpc } from "@stellar/stellar-sdk";

import { generateEncryptionKeypair, openShare, sameBytes, unlockArchive } from "./envelope";
import { Escrow, type Terms } from "./escrow";
import type { Network } from "./networks";

export type CustodianState = "holding" | "confirmed" | "unreachable" | "passed-on";

export interface Step {
  kind: "done" | "refused" | "info";
  text: string;
  /** Present when the step is a transaction on the network. */
  hash?: string;
}

/** What has changed for someone watching. The web page draws it. */
export interface Scene {
  vendor?: "present" | "silent" | "gone";
  custodians?: Partial<Record<0 | 1 | 2, CustodianState>>;
  /** What the customer sees when it opens the deposited file. */
  file?: { readable: boolean; content: Uint8Array };
}

export interface ScenarioResult {
  contract: string;
  agreement: number;
}

const XLM = 10_000_000n;
const CHECK_IN_EVERY = 30n; // seconds; months in real life
const ANSWER_PERIOD = 15n;

const SOURCE = `// billing-engine 1.0.0
export function invoiceTotal(lines) {
  return lines.reduce((sum, line) => sum + line.quantity * line.unitPrice, 0);
}
`;

export async function runScenario(
  network: Network,
  contractId: string,
  report: (step: Step) => void,
  show: (scene: Scene) => void = () => {},
): Promise<ScenarioResult> {
  const server = new rpc.Server(network.rpcUrl);
  const done = (text: string, hash?: string) => report({ kind: "done", text, hash });
  const info = (text: string) => report({ kind: "info", text });
  const refused = async (text: string, attempt: Promise<unknown>) => {
    report({ kind: "refused", text: `${text}: ${await reasonForRefusal(attempt)}` });
  };
  const waitUntil = async (time: bigint) => {
    while (BigInt((await server.getLatestLedger()).closeTime) <= time) {
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
  };

  const party = async () => {
    const signer = Keypair.random();
    await server.fundAddress(signer.publicKey());
    const escrow = new Escrow(network, contractId, signer);
    return { escrow, address: signer.publicKey(), key: generateEncryptionKeypair() };
  };
  const [vendor, customer, arbiter, ...custodians] = await Promise.all([
    party(), party(), party(), party(), party(), party(),
  ]);
  const [first, second, third] = custodians as [typeof vendor, typeof vendor, typeof vendor];
  await Promise.all(
    [customer, ...custodians].map(({ escrow, key }) => escrow.publishKey(key.publicKey)),
  );
  done("The customer and three custodians published ML-KEM-768 + X25519 keys");

  const terms: Terms = {
    vendor: vendor.address,
    customer: customer.address,
    arbiter: arbiter.address,
    custodians: custodians.map(({ address }) => address),
    threshold: 2,
    token: Asset.native().contractId(network.passphrase),
    vendor_fee: 100n * XLM,
    custodian_fee: 5n * XLM,
    fee_every: 86_400n,
    check_in_every: CHECK_IN_EVERY,
    answer_period: ANSWER_PERIOD,
  };
  const opened = await customer.escrow.open(terms, 1_000n * XLM);
  const id = opened.result;
  done(`The customer opened agreement ${id} and paid in 1,000 XLM for maintenance`, opened.hash);

  // --- A deposit. ---
  const source = new TextEncoder().encode(SOURCE);
  const deposit = await vendor.escrow.deposit(id, "1.0.0", source, async () => "");
  const { archive } = deposit;
  done("The vendor encrypted release 1.0.0 and deposited three sealed shares", deposit.hash);
  show({
    vendor: "present",
    custodians: { 0: "holding", 1: "holding", 2: "holding" },
    file: { readable: false, content: archive },
  });

  const { release, shares } = await first.escrow.deposited(id, deposit.number);
  const ownShare = await openShare(shares[0]!.sealed, first.key.secretKey, {
    networkPassphrase: network.passphrase,
    contractId,
    agreement: id,
    deposit: deposit.number,
    custodian: first.address,
    reader: first.address,
  });
  await refused(
    "One custodian tries to open the source alone",
    unlockArchive(archive, [ownShare]),
  );

  const confirmed = await first.escrow.confirm(id, archive, first.key);
  done("Custodian 1 checked its share and confirmed", confirmed.hash);
  show({ custodians: { 0: "confirmed" } });
  const completed = await second.escrow.confirm(id, archive, second.key);
  done("Custodian 2 confirmed, so the vendor was paid 100 XLM", completed.hash);
  show({ custodians: { 1: "confirmed" } });
  const extra = await third.escrow.confirm(id, archive, third.key);
  done("Custodian 3 confirmed too", extra.hash);
  show({ custodians: { 2: "confirmed" } });

  // --- A missed check-in that turns out to be nothing. ---
  const returned = await vendor.escrow.checkIn(id);
  done("The vendor checked in", returned.hash);
  await refused("The customer asks for the source now", customer.escrow.requestRelease(id));
  const overdue = async () => {
    const { last_check_in } = await customer.escrow.agreement(id);
    await waitUntil(last_check_in + CHECK_IN_EVERY);
  };
  await overdue();
  const early = await customer.escrow.requestRelease(id);
  done("The vendor missed a check-in; the customer asked for the source", early.hash);
  show({ vendor: "silent" });
  const answered = await vendor.escrow.checkIn(id);
  done("The vendor answered in time, which cancelled the request", answered.hash);
  show({ vendor: "present" });

  // --- The vendor is gone. ---
  await overdue();
  const request = await customer.escrow.requestRelease(id);
  done("The vendor went silent again; the customer asked again", request.hash);
  show({ vendor: "silent" });
  await refused(
    "A custodian tries to hand over its share before the vendor's time to answer is up",
    first.escrow.client.hand_over({
      custodian: first.address,
      id,
      key_id: shares[0]!.key_id,
      sealed: shares[0]!.sealed,
    }),
  );
  const { requested_at } = await customer.escrow.agreement(id);
  await waitUntil(requested_at + ANSWER_PERIOD);
  info("No answer: the release is open");
  show({ vendor: "gone" });
  await refused("The vendor tries to check in now", vendor.escrow.checkIn(id));

  // --- Two of three custodians are enough. ---
  const share1 = await first.escrow.handOver(id, first.key);
  done("Custodian 1 sealed its share to the customer", share1.hash);
  show({ custodians: { 0: "passed-on" } });
  await refused(
    "The customer tries with one share",
    customer.escrow.recover(id, archive, customer.key),
  );
  info("Custodian 2 is unreachable");
  show({ custodians: { 1: "unreachable" } });
  const share3 = await third.escrow.handOver(id, third.key);
  done("Custodian 3 sealed its share to the customer", share3.hash);
  show({ custodians: { 2: "passed-on" } });
  const recovered = await customer.escrow.recover(id, archive, customer.key);
  if (!sameBytes(recovered, source)) throw new Error("The recovered source is different");
  done(`The customer opened release ${release.version}: identical to what the vendor deposited`);
  show({ file: { readable: true, content: recovered } });

  return { contract: contractId, agreement: id };
}

/** Why a call failed. Refused calls are only simulated, so they have no transaction. */
async function reasonForRefusal(attempt: Promise<unknown>): Promise<string> {
  let outcome: unknown;
  try {
    outcome = await attempt;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  const { result } = (outcome ?? {}) as {
    result?: { isErr?: () => boolean; unwrapErr?: () => { message: string } };
  };
  if (result?.isErr?.()) return result.unwrapErr!().message;
  throw new Error("Something went through that should have been refused");
}
