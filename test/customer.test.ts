import assert from "node:assert/strict";
import test from "node:test";

import { randomBytes, toHex } from "../src/bytes";
import { Custodian } from "../src/custodian";
import { Customer } from "../src/customer";
import { Stage } from "../src/escrow";
import { MemoryStore } from "../src/files";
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

test("a custodian that hands over a wrong share does not spoil the others", async () => {
  const scene = await newScene();
  release(scene);
  for (const helper of scene.helpers) await helper.tend(AGREEMENT);
  const { handedShares } = scene.ledger;
  const [first, second] = [...handedShares.keys()] as [string, string];
  const { key_id, data } = handedShares.get(second)!;
  handedShares.set(first, { key_id, data });
  assert.deepEqual(await scene.reader.recover(AGREEMENT), BUILD.source);
  handedShares.set(first, { key_id, data: Buffer.from(randomBytes(data.length)) });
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
