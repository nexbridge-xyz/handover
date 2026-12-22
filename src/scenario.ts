// The whole story on testnet, with every party played by a throwaway key.
// Runs in Node (`npm run demo`) and in the browser (`npm run web`).
import { Asset, Keypair, nativeToScVal, rpc, scValToNative } from "@stellar/stellar-sdk";

import { randomBytes, sameBytes, sha256Hex, toHex } from "./bytes";
import { Custodian, describeDeed, type Deed } from "./custodian";
import { Customer } from "./customer";
import { SHARE_BYTES, unlockArchive } from "./envelope";
import { Escrow, Stage, type Terms } from "./escrow";
import type { Issuer } from "./evidence";
import { MemoryStore } from "./files";
import { Identity } from "./identity";
import type { Network } from "./networks";
import { checkProof, type Proof } from "./proof";
import { openWithHalves } from "./quantum";
import { openKeyPart, sealRelease, type Bundle } from "./release";
import { StandInIssuer } from "./stand-in";
import type { Transport } from "./transport";

/** One thing that happens. Reads as a sentence that starts with the actor. */
export interface Step {
  actor: string;
  text: string;
  /** The actor was refused, for this reason. */
  refusal?: string;
  /** Hash of the transaction, if there was one. */
  transaction?: string;
  /** Page with the log of a build. */
  log?: string;
  /** Title of the part of the story that starts here. */
  chapter?: string;
  /** What has changed for someone who watches. The web page draws it. */
  scene?: Scene;
}

export interface Scene {
  vendor?: "present" | "silent" | "gone";
  /** By name. */
  custodians?: Record<string, "sealed" | "confirmed" | "unreachable" | "handed over">;
  /** The start of the encrypted archive that the custodians keep, in hex. */
  archive?: string;
  /** What the customer has opened. */
  source?: Uint8Array;
}

/** Releases the vendor's software: GitHub, or a program that takes its place. */
export interface BuildServer {
  name: string;
  /** Signs for the build. The custodians trust nobody else. */
  issuer: Issuer;
  /** The repository and the workflow that the agreement has to name. */
  origin: Terms["origin"];
  release(agreement: number): Promise<Delivery>;
}

export interface Delivery {
  /** The file that the customer runs. */
  software: Uint8Array;
  bundle: Bundle;
  archive: Uint8Array;
  /** The page with the log of the build, if there is one. */
  log?: string;
}

/** What a computer and a web page do differently. */
export interface Theatre {
  transport: Transport;
  /** Makes a custodian reachable and has it look at the ledger every few seconds. */
  serve(custodian: Custodian, name: string): Promise<{ address: string; stop(): Promise<void> }>;
  buildServer: BuildServer;
  /** Builds the software from the packed source. */
  rebuild(source: Uint8Array): Promise<Uint8Array>;
  report(step: Step): void;
}

/** What it takes to check a run again later. */
export interface Outcome {
  agreement: number;
  /** What the customer gave the auditor. */
  proof: Proof;
  /** What the customer opened the source with. */
  customer: Identity;
  archive: Uint8Array;
}

const XLM = 10_000_000n;
const VENDOR_FEE = 100n * XLM;
/** In seconds. These take months and weeks in real life. */
const CHECK_IN_EVERY = 20n;
const ANSWER_PERIOD = 20n;
const DAY = 86_400n;
const NAMES = ["Custodian 1", "Custodian 2", "Custodian 3"] as const;

export async function runScenario(
  network: Network,
  contractId: string,
  theatre: Theatre,
): Promise<Outcome> {
  const { buildServer, transport } = theatre;
  const { issuer, origin } = buildServer;
  const server = new rpc.Server(network.rpcUrl);
  const report = (actor: string, text: string, more: Partial<Step> = {}) =>
    theatre.report({ actor, text, ...more });
  const refused = async (
    actor: string,
    text: string,
    attempt: Promise<unknown>,
    more: Partial<Step> = {},
  ) => report(actor, text, { refusal: await reasonForRefusal(attempt), ...more });

  // --- Everyone gets an account and publishes its keys. ---
  const newParty = async () => {
    const signer = Keypair.random();
    await server.fundAddress(signer.publicKey());
    const escrow = new Escrow(network, contractId, signer);
    return { address: signer.publicKey(), escrow, identity: Identity.generate() };
  };
  const deeds: Deed[] = [];
  const newCustodian = async (name: string) => {
    const party = await newParty();
    const program = new Custodian({
      ...party,
      files: new MemoryStore(),
      agreements: [],
      issuer,
      transport,
      report: (deed) => {
        deeds.push(deed);
        report(name, ...stepOf(name, deed));
      },
    });
    const service = await theatre.serve(program, name);
    await party.escrow.publishProfile(party.identity, service.address);
    return { ...party, name, program, service };
  };
  const [vendor, customer, arbiter, first, second, third] = await Promise.all([
    newParty(),
    newParty(),
    newParty(),
    newCustodian(NAMES[0]),
    newCustodian(NAMES[1]),
    newCustodian(NAMES[2]),
  ]);
  const custodians = [first, second, third];
  /** Waits until the custodians have done this so many times. */
  const deedsOf = (kinds: Deed["kind"][], count: number) =>
    until(async () => deeds.filter(({ kind }) => kinds.includes(kind)).length === count);
  await customer.escrow.publishProfile(customer.identity);
  const reader = new Customer(customer.escrow, customer.identity, issuer, transport);

  try {
    report("Everyone", "has a new testnet account and has published post-quantum keys", {
      chapter: "The agreement",
      scene: { vendor: "present" },
    });
    const terms: Terms = {
      vendor: vendor.address,
      customer: customer.address,
      arbiter: arbiter.address,
      custodians: custodians.map(({ address }) => address),
      threshold: 2,
      origin,
      token: Asset.native().contractId(network.passphrase),
      vendor_fee: VENDOR_FEE,
      custodian_fee: 5n * XLM,
      fee_every: DAY,
      check_in_every: CHECK_IN_EVERY,
      answer_period: ANSWER_PERIOD,
      ends_at: BigInt(Math.floor(Date.now() / 1000)) + 365n * DAY,
    };
    const opened = await customer.escrow.open(terms, 1_000n * XLM);
    const id = opened.result;
    report("Customer", `opens agreement ${id}: 100 XLM to the vendor for source that builds`, {
      transaction: opened.hash,
    });
    const accepted = await vendor.escrow.accept(id, terms);
    report("Vendor", "accepts these exact terms", { transaction: accepted.hash });

    // --- The build server does its work, and the custodians theirs. ---
    const { software, bundle, archive, log } = await buildServer.release(id);
    report(buildServer.name, "packs the source, then builds the software from that pack alone", {
      chapter: "A release",
      log,
    });
    report(
      buildServer.name,
      "encrypts the source, seals a part of the key to each custodian and one to the customer, " +
        "and signs a statement of what it built",
      { scene: { archive: toHex(archive.slice(0, 90)) } },
    );
    for (const { program, service } of custodians) {
      program.agreements.add(id);
      await transport.send(service.address, bundle, archive);
    }
    report("Custodians", "get all of this. The build needed no wallet and no secrets");
    await deedsOf(["deposited", "confirmed"], 3);
    const { paid, transaction } = await findPayment(server, contractId, id);
    report("Contract", `has paid the vendor ${paid / XLM} XLM upon the second confirmation`, {
      transaction,
    });

    // --- What the customer gets out of it every day. ---
    const { number, statement } = (await reader.findDeposit(id, software))!;
    report(
      "Customer",
      `checks the program that it runs: its source is in deposit ${number}, ` +
        `built from commit ${statement.commit.slice(0, 7)}`,
      { chapter: "Can the customer rely on it?" },
    );
    const proof = await reader.prove(id, number);
    const audit = await checkProof(vendor.escrow, proof, issuer);
    report(
      "Auditor",
      `checks the customer's proof of this: ${audit.deposit.confirmed.length} custodians confirmed ` +
        `it, and ${audit.statement.contents.committed.files} files build the program. ` +
        "The auditor cannot read them",
    );
    const changed = new TextDecoder().decode(software).replace("standard: 10", "standard: 12");
    if ((await reader.findDeposit(id, new TextEncoder().encode(changed))) !== undefined) {
      throw new Error("A changed program passed the check");
    }
    report("Customer", "checks a copy in which somebody changed the tax rate", {
      refusal: "No deposit contains the source of this file",
    });
    const forger = await StandInIssuer.create();
    const source = new TextEncoder().encode("nothing");
    const empty = { ...statement, version: "1.1.0", source, software };
    const forged = await sealRelease(vendor.escrow, id, empty, (audience) =>
      forger.sign(forger.claims(terms.origin, audience)),
    );
    await refused(
      "Vendor",
      "tries to deposit an empty project, with a statement that it signed itself",
      transport.send(first.service.address, forged.bundle, forged.archive),
    );

    // --- Nobody can read the source yet. ---
    const { release, shares, customer_part } = await vendor.escrow.deposited(id, number);
    const place = { ...vendor.escrow.place(id), archive: toHex(release.archive_hash) };
    const parts = await Promise.all(
      custodians.map(async ({ address, identity }, i) => {
        const context = { ...place, holder: address };
        return (await openKeyPart(shares[i]!.sealed, identity, context)).part;
      }),
    );
    await refused(
      "All custodians",
      "put their shares together to read the source behind the customer's back",
      unlockArchive(archive, parts, randomBytes(32)),
      { chapter: "Can anyone read it too early?" },
    );
    const sealedParts = [...shares.map(({ sealed }) => sealed), customer_part];
    const withX25519Alone = [...custodians, customer].map(async ({ address, identity }, i) => {
      const { data, key_id } = sealedParts[i]!;
      const reader = await identity.encryptionKey(key_id);
      return openWithHalves(data, reader, ["X25519"], { ...place, holder: address });
    });
    await refused(
      "Attacker",
      "copies the sealed shares from the ledger and gets every X25519 key from a quantum computer",
      Promise.any(withX25519Alone).catch(() => {
        throw new Error("None of them opens without the ML-KEM-768 key");
      }),
    );

    // --- A missed check-in that turns out to be nothing. ---
    const requestWhenOverdue = async (text: string, chapter: string) => {
      const { last_check_in } = await customer.escrow.agreement(id);
      await customer.escrow.waitUntil(last_check_in + CHECK_IN_EVERY);
      report("Vendor", "misses a check-in", { chapter, scene: { vendor: "silent" } });
      const { hash } = await customer.escrow.requestRelease(id, 1);
      report("Customer", text, { transaction: hash });
    };
    await requestWhenOverdue("asks for the source", "A false alarm");
    const answer = await vendor.escrow.checkIn(id);
    report("Vendor", "checks in, which cancels the request", {
      transaction: answer.hash,
      scene: { vendor: "present" },
    });

    // --- The vendor is gone, and so is a custodian. ---
    await requestWhenOverdue(
      `asks again. The vendor has ${ANSWER_PERIOD} seconds to answer, weeks in real life`,
      "The vendor disappears",
    );
    await first.service.stop();
    report("Custodian 1", "goes offline", { scene: { custodians: { [first.name]: "unreachable" } } });
    await until(async () => (await customer.escrow.stage(id)) === Stage.Released);
    report("Contract", "opens the release, as the vendor did not answer", {
      scene: { vendor: "gone" },
    });
    await refused("Vendor", "tries to stop it now", vendor.escrow.checkIn(id));
    await refused(
      "Custodian 3",
      "asks to be paid for a share that it made up",
      third.escrow.handOver(id, 1, randomBytes(SHARE_BYTES)),
    );
    await deedsOf(["handed over"], 2);
    const recovered = await reader.recover(id);
    report("Customer", "opens the source with its own part of the key and two shares", {
      scene: { source: recovered },
    });
    const rebuilt = await theatre.rebuild(recovered);
    if (!sameBytes(rebuilt, software)) throw new Error("The rebuilt software is different");
    const hash = (await sha256Hex(rebuilt)).slice(0, 16);
    report("Customer", `builds it and gets SHA-256 ${hash}…, the very program that it runs`);
    return { agreement: id, proof, customer: customer.identity, archive };
  } finally {
    await Promise.all(custodians.map(({ service }) => service.stop()));
  }
}

/** What a custodian did, as the rest of a step. */
function stepOf(name: string, deed: Deed): [string, Partial<Step>] {
  const { kind, reason, transaction } = deed;
  const scene: Scene = {};
  if (kind === "confirmed" || kind === "handed over") scene.custodians = { [name]: kind };
  if (kind === "deposited") {
    // It gives every custodian its share.
    const holding = Object.fromEntries(NAMES.map((holder) => [holder, "sealed" as const]));
    scene.custodians = { ...holding, [name]: "confirmed" };
  }
  return [describeDeed(deed), { refusal: reason, transaction, scene }];
}

/** The payment for the first deposit that enough custodians confirmed. */
async function findPayment(
  server: rpc.Server,
  contractId: string,
  id: number,
): Promise<{ paid: bigint; transaction: string }> {
  const topics = [nativeToScVal("protected", { type: "symbol" }), nativeToScVal(id, { type: "u32" })];
  const { sequence } = await server.getLatestLedger();
  return until(async () => {
    const { events } = await server.getEvents({
      startLedger: sequence - 100,
      filters: [
        {
          type: "contract",
          contractIds: [contractId],
          topics: [topics.map((topic) => topic.toXDR("base64"))],
        },
      ],
    });
    const [event] = events;
    return event && { paid: scValToNative(event.value).paid, transaction: event.txHash };
  });
}

/** Tries again until there is a result. One failure of the network is no reason to stop. */
async function until<T>(attempt: () => Promise<T | undefined | false>): Promise<T> {
  const deadline = Date.now() + 120_000;
  let problem = "there is no result yet";
  while (Date.now() < deadline) {
    try {
      const result = await attempt();
      if (result) return result;
    } catch (error) {
      problem = (error as Error).message;
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  throw new Error(`Testnet has not come this far in two minutes: ${problem}`);
}

async function reasonForRefusal(attempt: Promise<unknown>): Promise<string> {
  try {
    await attempt;
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("Something went through that should have been refused");
}
