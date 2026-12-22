import assert from "node:assert/strict";
import test from "node:test";

import { fromHex, randomBytes, toHex } from "../src/bytes";
import { Custodian } from "../src/custodian";
import { Customer } from "../src/customer";
import { decrypt } from "../src/envelope";
import { Stage } from "../src/escrow";
import { MemoryStore } from "../src/files";
import { checkProof } from "../src/proof";
import { DirectTransport } from "../src/transport";
import { AGREEMENT, BUILD, newRelease, newSetting, type Setting } from "./fixtures";

interface Scene extends Setting {
  transport: DirectTransport;
  helpers: Custodian[];
  reader: Customer;
}

/** An agreement with one deposit that all custodians confirmed. */
async function newScene(): Promise<Scene> {
  const setting = await newSetting();
  const { custodians, customer, escrow, issuer, ledger } = setting;
  const transport = new DirectTransport();
  const helpers = custodians.map(({ address, identity, service }) => {
    const options = { escrow: ledger.as(address), identity, files: new MemoryStore() };
    const helper = new Custodian({ ...options, agreements: [AGREEMENT], issuer, transport });
    transport.custodians.set(service, helper);
    return helper;
  });
  const { bundle, archive } = await newRelease(setting);
  await transport.send("first", bundle, archive);
  for (const helper of helpers) await helper.tend(AGREEMENT);
  const reader = new Customer(escrow, customer.identity, issuer, transport);
  return { ...setting, transport, helpers, reader };
}

function release({ ledger }: Setting): void {
  ledger.stage = Stage.Released;
  ledger.requested = 1;
}

test("the customer finds the deposit that its software was built from", async () => {
  const { reader } = await newScene();
  const coverage = await reader.findDeposit(AGREEMENT, BUILD.software);
  assert.equal(coverage?.number, 1);
  assert.equal(coverage.statement.commit, BUILD.commit);
  assert.equal(coverage.signatureChecked, true);
});

test("software that differs in one byte is not covered", async () => {
  const { reader } = await newScene();
  const changed = new Uint8Array(BUILD.software);
  changed[0]! ^= 1;
  assert.equal(await reader.findDeposit(AGREEMENT, changed), undefined);
});

test("a deposit without enough confirmations covers nothing", async () => {
  const { ledger, reader } = await newScene();
  ledger.deposits[0]!.confirmed.splice(1);
  assert.equal(await reader.findDeposit(AGREEMENT, BUILD.software), undefined);
});

test("a deposit that cannot be checked does not hide the one that covers the software", async () => {
  const { ledger, reader } = await newScene();
  const [genuine] = ledger.deposits;
  const release = { ...genuine!.release, evidence_hash: Buffer.from(randomBytes(32)) };
  ledger.add({ ...genuine!, release }, genuine!.confirmed);
  assert.equal((await reader.findDeposit(AGREEMENT, BUILD.software))?.number, 1);
  await assert.rejects(
    reader.findDeposit(AGREEMENT, randomBytes(10)),
    /Deposit 2 could not be checked: No custodian has file/,
  );
});

test("an auditor learns what was built, and nothing of the source", async () => {
  const { escrow, issuer, ledger, reader, transport } = await newScene();
  const proof = JSON.parse(JSON.stringify(await reader.prove(AGREEMENT, 1)));
  const { deposit, signatureChecked, statement } = await checkProof(escrow, proof, issuer);
  assert.equal(deposit.confirmed.length, 3);
  assert.equal(statement.commit, BUILD.commit);
  assert.ok(signatureChecked);
  const hash = toHex(ledger.deposits[0]!.release.archive_hash);
  const archive = await transport.download("first", hash);
  await assert.rejects(decrypt(fromHex(proof.evidence_key), archive));
});

test("a proof counts for one confirmed deposit only", async () => {
  const setting = await newScene();
  const { escrow, issuer, ledger, reader } = setting;
  const proof = await reader.prove(AGREEMENT, 1);
  const { bundle } = await newRelease(setting);
  ledger.add(bundle.sealed, ledger.deposits[0]!.confirmed);
  const other = checkProof(escrow, { ...proof, deposit: 2 }, issuer);
  await assert.rejects(other, /not the file that was deposited/);
  ledger.deposits[0]!.confirmed.splice(1);
  await assert.rejects(checkProof(escrow, proof, issuer), /Not enough custodians/);
});

test("the statement stays readable when the issuer has dropped its key", async () => {
  const { customer, escrow, issuer, transport } = await newScene();
  const issuerLater = { url: issuer.url, keys: async () => [] };
  const later = new Customer(escrow, customer.identity, issuerLater, transport);
  const coverage = await later.findDeposit(AGREEMENT, BUILD.software);
  assert.equal(coverage?.signatureChecked, false);
});

test("the customer opens the source although one custodian is gone", async () => {
  const scene = await newScene();
  release(scene);
  scene.transport.custodians.delete("first");
  await scene.helpers[1]!.tend(AGREEMENT);
  await assert.rejects(scene.reader.recover(AGREEMENT), /1 of the 2 shares it takes have arrived/);
  await scene.helpers[2]!.tend(AGREEMENT);
  assert.deepEqual(await scene.reader.recover(AGREEMENT), BUILD.source);
});

test("a custodian that serves another file is skipped", async () => {
  const scene = await newScene();
  release(scene);
  for (const helper of scene.helpers) await helper.tend(AGREEMENT);
  const { transport } = scene;
  const genuine = transport.download.bind(transport);
  transport.download = async (service, hash) =>
    service === "first" ? randomBytes(100) : genuine(service, hash);
  assert.deepEqual(await scene.reader.recover(AGREEMENT), BUILD.source);
  transport.download = async () => randomBytes(100);
  const archive = toHex(scene.ledger.deposits[0]!.release.archive_hash);
  await assert.rejects(scene.reader.recover(AGREEMENT), new RegExp(`No custodian has file ${archive}`));
});

test("the customer's own copy of the encrypted source will do when no custodian has it", async () => {
  const scene = await newScene();
  release(scene);
  for (const helper of scene.helpers) await helper.tend(AGREEMENT);
  const { ledger, reader, transport } = scene;
  const copy = await transport.download("first", toHex(ledger.deposits[0]!.release.archive_hash));
  transport.custodians.clear();
  await assert.rejects(reader.recover(AGREEMENT), /No custodian has file/);
  assert.deepEqual(await reader.recover(AGREEMENT, copy), BUILD.source);
  const other = reader.recover(AGREEMENT, randomBytes(copy.length));
  await assert.rejects(other, /This is not the encrypted source of deposit 1/);
});
