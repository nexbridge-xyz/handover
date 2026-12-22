// `npm run handover -- <command>`: one command for each thing a party does.
// The signing key comes from HANDOVER_SECRET, never from the command line.
import { readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";

import { Keypair } from "@stellar/stellar-sdk";

import { sha256Hex, toHex } from "../bytes";
import { Custodian, describeDeed } from "../custodian";
import { Customer } from "../customer";
import { duties } from "../duties";
import { Escrow, Stage, type Terms } from "../escrow";
import { Identity } from "../identity";
import { TESTNET as network } from "../networks";
import { buildFromPack } from "../node/build";
import { deployContract } from "../node/deploy";
import { startService } from "../node/service";
import { DiskStore } from "../node/store";
import { checkProof, type Audit, type Proof } from "../proof";
import { decodeBundle } from "../release";
import { parseTerms } from "../terms";

interface Command {
  /** Names of the arguments. Those in brackets may be left out. */
  usage: string;
  about: string;
  run(...args: string[]): Promise<void>;
}

const { positionals, values: options } = parseArgs({
  allowPositionals: true,
  options: {
    archive: { type: "string" },
    files: { type: "string", default: "files" },
    host: { type: "string", default: "127.0.0.1" },
    port: { type: "string", default: "8080" },
  },
});
const identityFile = process.env.HANDOVER_IDENTITY ?? "handover.identity";
const contractId = process.env.HANDOVER_CONTRACT ?? network.contractId;

const COMMANDS: Record<string, Record<string, Command>> = {
  Everyone: {
    keygen: {
      usage: "",
      about: "make an identity file with new post-quantum keys",
      async run() {
        await saveIdentity(Identity.generate(), "wx");
        console.log(`Wrote ${identityFile}. Back it up: nobody can restore it.`);
      },
    },
    publish: {
      usage: "[address of your service]",
      about: "publish your public keys, or replace them with new ones",
      async run(service = "") {
        const escrow = signed();
        const current = await escrow.findProfile(escrow.address);
        const identity = (await loadIdentity()).withRevision((current?.revision ?? 0) + 1);
        // Saved first, so that no key is ever published that nobody has.
        await saveIdentity(identity);
        done(await escrow.publishProfile(identity, service));
      },
    },
    status: {
      usage: "<agreement>",
      about: "show an agreement and who has to do what",
      async run(id) {
        await showStatus(number(id));
      },
    },
    due: {
      usage: "<agreement> [days]",
      about: "fail if somebody has to act within 7 (or other) days; for a scheduled job",
      async run(id, days = "7") {
        const now = Math.floor(Date.now() / 1000);
        const urgent = await listDuties(number(id), now + Number(days) * 86_400);
        console.log(urgent.length ? urgent.join("\n") : `Nothing is due within ${days} days`);
        if (urgent.length) process.exitCode = 1;
      },
    },
  },
  Customer: {
    open: {
      usage: "<terms.json> <funds>",
      about: "propose an agreement; see docs/terms.example.json",
      async run(file, funds) {
        const sent = await signed().open(await loadTerms(file!), amount(funds));
        console.log(`Agreement ${sent.result}`);
        done(sent);
      },
    },
    fund: {
      usage: "<agreement> <amount>",
      about: "add money for fees",
      run: async (id, value) => done(await signed().fund(number(id), amount(value))),
    },
    check: {
      usage: "<agreement> <file>",
      about: "fail unless the source of this very file is in escrow",
      async run(id, file) {
        const software = await readFile(file!);
        const coverage = await (await customer()).findDeposit(number(id), software);
        if (!coverage) {
          throw new Error(`The source of ${file} (${await sha256Hex(software)}) is not in escrow`);
        }
        showAudit(coverage.number, coverage);
      },
    },
    prove: {
      usage: "<agreement> <deposit> <proof.json>",
      about: "write a proof for your auditor, which shows nothing of the source",
      async run(id, deposit, output) {
        const proof = await (await customer()).prove(number(id), number(deposit));
        await writeFile(output!, `${JSON.stringify(proof, null, 2)}\n`, { flag: "wx" });
        console.log(`Wrote ${output}. Whoever has it can read what the build server stated.`);
      },
    },
    request: {
      usage: "<agreement> [deposit]",
      about: "ask for the source after a missed check-in, or for another version later",
      async run(id, deposit) {
        const escrow = signed();
        const { protected: latest } = await escrow.agreement(number(id));
        const wanted = deposit ? number(deposit) : latest;
        const isOpen = (await escrow.stage(number(id))) === Stage.Released;
        done(await escrow[isOpen ? "requestVersion" : "requestRelease"](number(id), wanted));
      },
    },
    recover: {
      usage: "<agreement> <output.tar.gz>",
      about: "open the source after a release (--archive, if you have the encrypted file)",
      async run(id, output) {
        const copy = options.archive && (await readFile(options.archive));
        const source = await (await customer()).recover(number(id), copy || undefined);
        await writeFile(output!, source, { flag: "wx" });
        console.log(`Wrote ${output}. Its recipe.json says how it is built; rebuild does it.`);
      },
    },
    rebuild: {
      usage: "<source.tar.gz> <output>",
      about: "build the software from it, in a container without a network",
      async run(source, output) {
        const software = await buildFromPack(await readFile(source!));
        await writeFile(output!, software, { flag: "wx" });
        console.log(`Wrote ${output}, SHA-256 ${await sha256Hex(software)}`);
      },
    },
    withdraw: {
      usage: "<agreement>",
      about: "take back the money that was not spent",
      run: async (id) => done(await signed().withdraw(number(id))),
    },
    close: {
      usage: "<agreement>",
      about: "end the agreement and take back all the money",
      run: async (id) => done(await signed().close(number(id))),
    },
  },
  Vendor: {
    accept: {
      usage: "<agreement> <terms.json>",
      about: "accept an agreement if it has exactly these terms",
      run: async (id, file) => done(await signed().accept(number(id), await loadTerms(file!))),
    },
    "check-in": {
      usage: "<agreement>",
      about: "show that you are still there",
      run: async (id) => done(await signed().checkIn(number(id))),
    },
  },
  Custodian: {
    serve: {
      usage: "<agreement> [more agreements]",
      about: "do a custodian's work until stopped (--port, --host, --files)",
      async run(...ids) {
        const service = await startService(await custodian(ids.map(number)), {
          host: options.host,
          port: Number(options.port),
          onError: (id, error) => log(`Agreement ${id}: ${error.message}`),
        });
        log(`Listening on ${service.address}. The internet must reach it through https`);
        process.once("SIGINT", () => void service.stop());
        process.once("SIGTERM", () => void service.stop());
      },
    },
    import: {
      usage: "<folder>",
      about: "take a release by hand: the workflow's artifact `handover-deposit-…`",
      async run(folder) {
        const bundle = decodeBundle(await readFile(join(folder!, "bundle.json"), "utf8"));
        const { agreement, sealed } = bundle;
        const self = await custodian([agreement]);
        await self.receive(bundle);
        const hash = toHex(sealed.release.archive_hash);
        await self.files.save(hash, [await readFile(join(folder!, "archive"))]);
        log("It is genuine. The custodians take turns to deposit it, which can take a minute");
        while (self.expects(hash)) {
          await self.tend(agreement);
          if (self.expects(hash)) await new Promise((resolve) => setTimeout(resolve, 5_000));
        }
      },
    },
  },
  Arbiter: {
    order: {
      usage: "<agreement> <deposit>",
      about: "open the release of a deposit at once",
      run: async (id, deposit) => done(await signed().orderRelease(number(id), number(deposit))),
    },
  },
  Anyone: {
    audit: {
      usage: "<proof.json> [file]",
      about: "check a customer's proof, and that it covers this very file",
      async run(path, file) {
        const proof: Proof = JSON.parse(await readFile(path!, "utf8"));
        const audit = await checkProof(readOnly(), proof);
        const { sha256 } = audit.statement.artifact;
        if (file && (await sha256Hex(await readFile(file))) !== sha256) {
          throw new Error(`Deposit ${proof.deposit} is for another file, with SHA-256 ${sha256}`);
        }
        showAudit(proof.deposit, audit);
      },
    },
    deploy: {
      usage: "",
      about: "put a new copy of the contract on testnet",
      async run() {
        console.log(await deployContract(network, signer()));
      },
    },
  },
};

const HELP = `Usage: npm run handover -- <command>

${Object.entries(COMMANDS)
  .map(([party, commands]) => {
    const lines = Object.entries(commands).map(
      ([name, { about, usage }]) => `  ${`${name} ${usage}`.padEnd(38)} ${about}`,
    );
    return `${party}\n${lines.join("\n")}`;
  })
  .join("\n\n")}

HANDOVER_SECRET    your Stellar secret key
HANDOVER_IDENTITY  your identity file, if it is not handover.identity
HANDOVER_CONTRACT  a contract other than ${network.contractId}

Everything runs on testnet. Amounts are in the token's smallest unit: 1 XLM or
USDC is 10000000.`;

// --- Input ---

function number(text: string | undefined): number {
  const value = Number(text);
  if (!Number.isInteger(value) || value < 1) throw new Error(`${text} is not a number from 1 up`);
  return value;
}

function amount(text: string | undefined): bigint {
  if (!/^\d+$/.test(text ?? "")) throw new Error(`${text} is not a whole amount`);
  return BigInt(text!);
}

function signer(): Keypair {
  const secret = process.env.HANDOVER_SECRET;
  if (!secret) throw new Error("Set HANDOVER_SECRET to your Stellar secret key");
  return Keypair.fromSecret(secret);
}

function signed(): Escrow {
  return new Escrow(network, contractId, signer());
}

function readOnly(): Escrow {
  return new Escrow(network, contractId);
}

async function loadTerms(file: string): Promise<Terms> {
  return parseTerms(await readFile(file, "utf8"));
}

async function loadIdentity(): Promise<Identity> {
  return Identity.parse(await readFile(identityFile, "utf8"));
}

/** The flag "wx" refuses to overwrite: a lost key cannot be made again. */
async function saveIdentity(identity: Identity, flag = "w"): Promise<void> {
  await writeFile(identityFile, identity.toString(), { flag, mode: 0o600 });
}

async function customer(): Promise<Customer> {
  return new Customer(readOnly(), await loadIdentity());
}

async function custodian(agreements: number[]): Promise<Custodian> {
  return new Custodian({
    escrow: signed(),
    identity: await loadIdentity(),
    files: new DiskStore(options.files),
    agreements,
    report(deed) {
      const { agreement, reason, transaction } = deed;
      log(`Agreement ${agreement}: ${describeDeed(deed)}`);
      if (reason) log(`  Refused: ${reason}`);
      if (transaction) log(`  ${network.explorerUrl}/tx/${transaction}`);
    },
  });
}

// --- Output ---

function log(line: string): void {
  console.log(`${new Date().toISOString()} ${line}`);
}

function done({ hash }: { hash: string }): void {
  console.log(`Done: ${network.explorerUrl}/tx/${hash}`);
}

function date(seconds: bigint): string {
  return seconds ? `${new Date(Number(seconds) * 1000).toISOString().slice(0, 16)}Z` : "never";
}

/** What has to be done until a Unix time. */
async function listDuties(id: number, until = Infinity): Promise<string[]> {
  const escrow = readOnly();
  const [agreement, stage] = await Promise.all([escrow.agreement(id), escrow.stage(id)]);
  return duties(agreement, stage, BigInt(Math.floor(Date.now() / 1000)))
    .filter(({ by }) => Number(by) <= until)
    .map(({ who, what, by }) => `By ${date(by)} the ${who} has to ${what}`);
}

async function showStatus(id: number): Promise<void> {
  const escrow = readOnly();
  const [agreement, stage] = await Promise.all([escrow.agreement(id), escrow.stage(id)]);
  const { terms } = agreement;
  const rows = {
    Stage: Stage[stage],
    Vendor: terms.vendor,
    Customer: terms.customer,
    Arbiter: terms.arbiter,
    Custodians: terms.custodians.join("\n              "),
    Needed: `${terms.threshold} custodians and the customer`,
    "Built by": terms.origin.workflow,
    From: `GitHub repository ${terms.origin.repository}`,
    Deposits: agreement.deposits,
    Protected: agreement.protected ? `up to deposit ${agreement.protected}` : "nothing yet",
    Funds: agreement.funds,
    "Last check-in": date(agreement.last_check_in),
    Ends: date(terms.ends_at),
  };
  for (const [name, value] of Object.entries(rows)) console.log(`${name.padEnd(13)} ${value}`);
  for (const duty of await listDuties(id)) console.log(duty);
}

function showAudit(number: number, { deposit, signatureChecked, statement }: Audit): void {
  const { artifact, commit, contents, recipe, run, version } = statement;
  const { committed, prepared } = contents;
  const lines = Object.entries(committed.lines).map(([type, count]) => `${count} of ${type}`);
  const rows = {
    Software: `${basename(recipe.artifact)} ${version}, SHA-256 ${artifact.sha256}`,
    "In escrow": `as deposit ${number} since ${date(deposit.deposited_at)}, confirmed by ${deposit.confirmed.length} custodians`,
    Built: `with \`${recipe.build}\` and no network, in ${recipe.image}`,
    "From commit": `${commit}: ${committed.files} files with ${lines.join(", ")} lines, ${committed.binary.files} binary files`,
    Prepared: recipe.prepare
      ? `with \`${recipe.prepare}\`: ${prepared.files} files, ${prepared.binary.files} of them binary`
      : "nothing",
    Log: run,
    Signature: signatureChecked
      ? "GitHub's, checked now"
      : "checked by the custodians; GitHub no longer publishes the key",
  };
  for (const [name, value] of Object.entries(rows)) console.log(`${name.padEnd(12)} ${value}`);
}

try {
  const [name = "help", ...args] = positionals;
  const command = Object.values(COMMANDS).flatMap((commands) => commands[name] ?? [])[0];
  if (!command) {
    console.log(HELP);
    if (name !== "help") throw new Error(`\nThere is no command ${name}`);
  } else if (args.length < (command.usage.match(/</g)?.length ?? 0)) {
    throw new Error(`Usage: npm run handover -- ${name} ${command.usage}`);
  } else {
    await command.run(...args);
  }
} catch (error) {
  const { code, message, path } = error as NodeJS.ErrnoException;
  console.error(code === "EEXIST" ? `${path} is there already, and is not overwritten` : message);
  process.exitCode = 1;
}
