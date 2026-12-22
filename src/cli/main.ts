// `npm run handover -- <command>`: one command for each thing a party does.
// The signing key comes from HANDOVER_SECRET, never from the command line.
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";

import { Keypair, Operation, hash, rpc, TransactionBuilder } from "@stellar/stellar-sdk";

import { encryptionKeypair, generateEncryptionKeypair, sha256 } from "../envelope";
import { Escrow, Stage, type Terms } from "../escrow";
import { Client } from "../generated/contract";
import { TESTNET as network } from "../networks";

const USAGE = `Usage: npm run handover -- <command>

Everyone
  keygen                                  create an encryption key file
  publish-key                             publish its public half
  status <agreement>

Customer
  open <terms.json> <funds>               see docs/terms.example.json
  fund <agreement> <amount>
  request <agreement>                     ask for the source
  recover <agreement> <archive> <output>  open it once the shares have arrived
  withdraw <agreement>
  close <agreement>

Vendor
  deposit <agreement> <version> <source archive> <encrypted output> [address]
  check-in <agreement>

Custodian
  confirm <agreement> <encrypted archive>
  hand-over <agreement>

Arbiter
  order <agreement>

Anyone
  deploy                                  put a new copy of the contract on testnet

Amounts are in the token's smallest unit. HANDOVER_SECRET holds the Stellar
secret key, HANDOVER_KEY the path of the encryption key file (handover.key),
HANDOVER_CONTRACT another contract than ${network.contractId}.
`;

const { positionals } = parseArgs({ allowPositionals: true });
const [command = "help", ...args] = positionals;
const keyFile = process.env.HANDOVER_KEY ?? "handover.key";

function argument(index: number, name: string): string {
  const value = args[index];
  if (value === undefined) throw new Error(`Missing <${name}>\n\n${USAGE}`);
  return value;
}

function agreementId(): number {
  const id = Number(argument(0, "agreement"));
  if (!Number.isInteger(id) || id < 1) throw new Error("The agreement must be a number");
  return id;
}

function signer(): Keypair {
  const secret = process.env.HANDOVER_SECRET;
  if (!secret) throw new Error("Set HANDOVER_SECRET to your Stellar secret key");
  return Keypair.fromSecret(secret);
}

function escrow(options = { readOnly: false }): Escrow {
  const contractId = process.env.HANDOVER_CONTRACT ?? network.contractId;
  return new Escrow(network, contractId, options.readOnly ? undefined : signer());
}

async function encryptionKey() {
  const hex = (await readFile(keyFile, "utf8")).trim();
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error(`${keyFile} is not an encryption key file`);
  return encryptionKeypair(Buffer.from(hex, "hex"));
}

/** Terms in JSON hold numbers; the contract wants big integers. */
async function readTerms(path: string): Promise<Terms> {
  const json = JSON.parse(await readFile(path, "utf8"));
  const big = ["vendor_fee", "custodian_fee", "fee_every", "check_in_every", "answer_period"];
  for (const name of big) json[name] = BigInt(json[name]);
  return json;
}

const time = (seconds: bigint) =>
  seconds === 0n ? "never" : new Date(Number(seconds) * 1000).toISOString();

const sent = (hash: string) => console.log(`Done: ${network.explorerUrl}/tx/${hash}`);

const commands: Record<string, () => Promise<void>> = {
  async help() {
    console.log(USAGE);
  },
  async keygen() {
    const { secretKey } = generateEncryptionKeypair();
    // "wx" refuses to overwrite: losing this key means losing the shares sealed to it.
    await writeFile(keyFile, `${Buffer.from(secretKey).toString("hex")}\n`, {
      flag: "wx",
      mode: 0o600,
    });
    console.log(`Wrote ${keyFile}. Back it up; nobody can restore it.`);
  },
  async "publish-key"() {
    sent(await escrow().publishKey((await encryptionKey()).publicKey));
  },
  async status() {
    const { stage, agreement, protectedDeposit } = await escrow({ readOnly: true }).status(
      agreementId(),
    );
    const { terms } = agreement;
    console.log(`Stage            ${Stage[stage]}`);
    console.log(`Vendor           ${terms.vendor}`);
    console.log(`Customer         ${terms.customer}`);
    console.log(`Protected        ${protectedDeposit?.release.version ?? "nothing yet"}`);
    console.log(`Archive address  ${protectedDeposit?.release.archive_uri || "none"}`);
    console.log(`Last check-in    ${time(agreement.last_check_in)}`);
    console.log(`Next one due     ${time(agreement.last_check_in + terms.check_in_every)}`);
    console.log(`Funds            ${agreement.funds}`);
    console.log(`Shares passed on ${agreement.handed_over.length} of ${terms.threshold} needed`);
  },
  async open() {
    const terms = await readTerms(argument(0, "terms.json"));
    const { hash, result } = await escrow().open(terms, BigInt(argument(1, "funds")));
    console.log(`Agreement ${result}`);
    sent(hash);
  },
  async fund() {
    sent((await escrow().fund(agreementId(), BigInt(argument(1, "amount")))).hash);
  },
  async request() {
    sent((await escrow().requestRelease(agreementId())).hash);
  },
  async recover() {
    const id = agreementId();
    const archive = await readFile(argument(1, "archive"));
    const output = argument(2, "output");
    const source = await escrow({ readOnly: true }).recover(id, archive, await encryptionKey());
    await writeFile(output, source, { flag: "wx" });
    console.log(`Wrote ${output}`);
  },
  async withdraw() {
    sent((await escrow().withdraw(agreementId())).hash);
  },
  async close() {
    sent((await escrow().close(agreementId())).hash);
  },
  async deposit() {
    const id = agreementId();
    const version = argument(1, "version");
    const source = await readFile(argument(2, "source archive"));
    const output = argument(3, "encrypted output");
    const { hash, number } = await escrow().deposit(id, version, source, async (archive) => {
      await writeFile(output, archive, { flag: "wx" });
      return args[4] ?? "";
    });
    console.log(`Deposit ${number}. Give ${output} to the customer and the custodians.`);
    sent(hash);
  },
  async "check-in"() {
    sent((await escrow().checkIn(agreementId())).hash);
  },
  async confirm() {
    const archive = await readFile(argument(1, "encrypted archive"));
    sent((await escrow().confirm(agreementId(), archive, await encryptionKey())).hash);
  },
  async "hand-over"() {
    sent((await escrow().handOver(agreementId(), await encryptionKey())).hash);
  },
  async order() {
    sent((await escrow().orderRelease(agreementId())).hash);
  },
  async deploy() {
    const key = signer();
    const wasm = await readFile(new URL("../../wasm/handover.wasm", import.meta.url));
    const server = new rpc.Server(network.rpcUrl);
    const upload = new TransactionBuilder(await server.getAccount(key.publicKey()), {
      fee: "1000000",
      networkPassphrase: network.passphrase,
    })
      .addOperation(Operation.uploadContractWasm({ wasm }))
      .setTimeout(60)
      .build();
    const prepared = await server.prepareTransaction(upload);
    prepared.sign(key);
    const { status } = await server.pollTransaction((await server.sendTransaction(prepared)).hash);
    if (status !== "SUCCESS") throw new Error(`The upload failed: ${status}`);
    const deployment = await Client.deploy({
      networkPassphrase: network.passphrase,
      rpcUrl: network.rpcUrl,
      publicKey: key.publicKey(),
      signTransaction: key,
      wasmHash: Buffer.from(hash(wasm)).toString("hex"),
    });
    const { result } = await deployment.signAndSend();
    console.log(`Contract ${result.options.contractId}`);
    console.log(`Wasm     ${Buffer.from(await sha256(wasm)).toString("hex")}`);
  },
};

try {
  const run = commands[command];
  if (!run) throw new Error(`Unknown command ${command}\n\n${USAGE}`);
  await run();
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
