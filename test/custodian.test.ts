import assert from "node:assert/strict";
import test from "node:test";

import { randomBytes, sha256 } from "../src/bytes";
import { Custodian, type Deed } from "../src/custodian";
import { Stage } from "../src/escrow";
import { MemoryStore } from "../src/files";
import { DirectTransport } from "../src/transport";
import {
  AGREEMENT,
  archiveHash,
  newRelease,
  newSetting,
  type Ledger,
  type Party,
  type Setting,
} from "./fixtures";

interface Scene extends Setting {
  transport: DirectTransport;
  deeds: Deed[];
  /** Starts a custodian's program with no files, as if on a new computer. */
  start(party: Party): Custodian;
}

async function newScene(): Promise<Scene> {
  const setting = await newSetting();
  const { ledger, issuer } = setting;
  const transport = new DirectTransport();
  const deeds: Deed[] = [];
  const start = ({ address, identity, service }: Party) => {
    const custodian = new Custodian({
      escrow: ledger.as(address),
      identity,
      files: new MemoryStore(),
      agreements: [AGREEMENT],
      issuer,
      transport,
      report: (deed) => deeds.push(deed),
    });
    transport.custodians.set(service, custodian);
    return custodian;
  };
  return { ...setting, transport, deeds, start };
}

function confirmations({ deposits }: Ledger): number[] {
  return deposits.map(({ confirmed }) => confirmed.length);
}

test("a release that reaches one custodian is confirmed by all", async () => {
  const scene = await newScene();
  const [first, second, third] = scene.custodians.map(scene.start);
  const { bundle, archive } = await newRelease(scene);
  await scene.transport.send("first", bundle, archive);
  for (const custodian of [first, second, third]) await custodian!.tend(AGREEMENT);
  assert.deepEqual(confirmations(scene.ledger), [3]);
  assert.deepEqual(
    scene.deeds.map(({ kind }) => kind),
    ["deposited", "confirmed", "confirmed", "confirmed"],
  );
  assert.ok(await third!.files.has(archiveHash(bundle)), "the third got the archive as well");
});

test("nothing goes on the ledger before its archive has arrived", async () => {
  const scene = await newScene();
  const first = scene.start(scene.custodians[0]!);
  const { bundle, archive } = await newRelease(scene);
  await first.receive(bundle);
  await first.tend(AGREEMENT);
  assert.deepEqual(confirmations(scene.ledger), []);
  await first.files.save(archiveHash(bundle), [archive]);
  await first.tend(AGREEMENT);
  assert.deepEqual(confirmations(scene.ledger), [1]);
});

test("the next custodian steps in when the first does nothing", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const scene = await newScene();
  const [, second] = scene.custodians.map(scene.start);
  const { bundle, archive } = await newRelease(scene);
  await scene.transport.send("second", bundle, archive);
  await second!.tend(AGREEMENT);
  assert.deepEqual(confirmations(scene.ledger), []);
  t.mock.timers.tick(20_000);
  await second!.tend(AGREEMENT);
  assert.deepEqual(confirmations(scene.ledger), [1]);
});

test("a release that all received goes on the ledger once", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const scene = await newScene();
  const custodians = scene.custodians.map(scene.start);
  const { bundle, archive } = await newRelease(scene);
  for (const { service } of scene.custodians) await scene.transport.send(service, bundle, archive);
  await custodians[0]!.tend(AGREEMENT);
  t.mock.timers.tick(60_000);
  for (const custodian of custodians) await custodian.tend(AGREEMENT);
  assert.deepEqual(confirmations(scene.ledger), [3]);
});

test("deposits without genuine evidence are refused and do not hold up others", async () => {
  const scene = await newScene();
  const custodians = scene.custodians.map(scene.start);
  const { bundle, archive } = await newRelease(scene);
  const junk = randomBytes(500);
  const { release } = bundle.sealed;
  // The vendor deposits by itself: once with evidence that is junk, and once
  // with evidence that nobody has.
  for (const evidence_hash of [await sha256(junk), randomBytes(32)]) {
    const changed = { ...release, evidence_hash: Buffer.from(evidence_hash) };
    scene.ledger.add({ ...bundle.sealed, release: changed });
  }
  await custodians[0]!.files.save(Buffer.from(await sha256(junk)).toString("hex"), [junk]);
  await scene.transport.send("first", bundle, archive);
  for (const custodian of custodians) {
    await assert.rejects(custodian.tend(AGREEMENT), /Deposit 2: No custodian has file/);
  }
  assert.deepEqual(confirmations(scene.ledger), [0, 0, 3]);
  const reasons = scene.deeds.filter(({ kind }) => kind === "refused").map(({ reason }) => reason);
  assert.deepEqual(reasons, Array(3).fill("The evidence does not open"));
});

test("a spoiled copy on the ledger does not keep out the genuine release", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const scene = await newScene();
  const [, second, third] = scene.custodians.map(scene.start);
  const { bundle, archive } = await newRelease(scene);
  await scene.transport.send("second", bundle, archive);
  // The first custodian is dishonest, and faster than the others.
  const shares = bundle.sealed.shares.map(({ commitment, sealed: { key_id, data } }) => ({
    commitment,
    sealed: { key_id, data: Buffer.from(randomBytes(data.length)) },
  }));
  scene.ledger.add({ ...bundle.sealed, shares });
  t.mock.timers.tick(20_000);
  await second!.tend(AGREEMENT);
  await third!.tend(AGREEMENT);
  assert.deepEqual(confirmations(scene.ledger), [0, 2]);
});

test("a share that does not match its commitment is refused", async () => {
  const scene = await newScene();
  const first = scene.start(scene.custodians[0]!);
  const { bundle } = await newRelease(scene);
  bundle.sealed.shares[0]!.commitment = Buffer.from(randomBytes(32));
  await assert.rejects(first.receive(bundle), /does not match its commitment/);
});

test("a custodian takes releases only for the agreements that it serves", async () => {
  const scene = await newScene();
  const first = scene.start(scene.custodians[0]!);
  const { bundle } = await newRelease(scene);
  await assert.rejects(first.receive({ ...bundle, agreement: 8 }), /does not serve agreement 8/);
  assert.equal(first.expects(archiveHash(bundle)), false);
  await first.receive(bundle);
  assert.equal(first.expects(archiveHash(bundle)), true);
});

test("a custodian that lost its files gets them back from the others", async () => {
  const scene = await newScene();
  const custodians = scene.custodians.map(scene.start);
  const { bundle, archive } = await newRelease(scene);
  await scene.transport.send("first", bundle, archive);
  for (const custodian of custodians) await custodian.tend(AGREEMENT);
  const replacement = scene.start(scene.custodians[0]!);
  await replacement.tend(AGREEMENT);
  assert.ok(await replacement.files.has(archiveHash(bundle)));
  assert.deepEqual(confirmations(scene.ledger), [3]);
});

test("shares are handed over once, and again after the customer replaced its key", async () => {
  const scene = await newScene();
  const { customer, deeds, ledger } = scene;
  const first = scene.start(scene.custodians[0]!);
  const { bundle, archive } = await newRelease(scene);
  await scene.transport.send("first", bundle, archive);
  await first.tend(AGREEMENT);
  assert.equal(ledger.handedShares.size, 0);

  ledger.requested = 1;
  ledger.stage = Stage.Released;
  const countHandedOver = () => deeds.filter(({ kind }) => kind === "handed over").length;
  await first.tend(AGREEMENT);
  await first.tend(AGREEMENT);
  assert.equal(countHandedOver(), 1);
  customer.identity = customer.identity.withRevision(2);
  customer.revision = 2;
  await first.tend(AGREEMENT);
  assert.equal(countHandedOver(), 2);
});
