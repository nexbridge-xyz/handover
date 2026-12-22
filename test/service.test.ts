import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";

import { concat, randomBytes, sha256Hex } from "../src/bytes";
import { Custodian } from "../src/custodian";
import { startService, type Service } from "../src/node/service";
import { DiskStore } from "../src/node/store";
import { encodeBundle } from "../src/release";
import { HTTP, httpTransport } from "../src/transport";
import { AGREEMENT, archiveHash, newRelease, newSetting } from "./fixtures";

const setting = await newSetting();
const { ledger } = setting;
const services: Service[] = [];
let directory: string;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "handover-test-"));
  for (const [i, { address, identity }] of setting.custodians.entries()) {
    const custodian = new Custodian({
      escrow: ledger.as(address),
      identity,
      files: new DiskStore(join(directory, String(i))),
      agreements: [AGREEMENT],
      issuer: setting.issuer,
    });
    const service = await startService(custodian, { every: 0.1 });
    services.push(service);
    setting.custodians[i]!.service = service.address;
  }
});

after(async () => {
  await Promise.all(services.map((service) => service.stop()));
  await rm(directory, { recursive: true });
});

async function eventually(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, "this took more than ten seconds");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function put(hash: string, body: Uint8Array<ArrayBuffer>): Promise<[number, string]> {
  const response = await fetch(`${services[0]!.address}/files/${hash}`, { method: "PUT", body });
  return [response.status, await response.text()];
}

test("a release that is sent to one service is confirmed by all of them", async () => {
  const { bundle, archive } = await newRelease(setting);
  await HTTP.send(services[0]!.address, bundle, archive);
  await eventually(() => ledger.deposits[0]?.confirmed.length === 3);
  for (const { address } of services) {
    assert.deepEqual(await HTTP.download(address, archiveHash(bundle)), archive);
  }
  await HTTP.send(services[0]!.address, bundle, archive);
});

test("only archives that belong to a release are taken", async () => {
  const file = randomBytes(1_000);
  assert.deepEqual(await put(await sha256Hex(file), file), [403, "This file is not expected"]);
  const { bundle, archive } = await newRelease(setting);
  const body = encodeBundle(bundle);
  const response = await fetch(`${services[0]!.address}/deposits`, { method: "POST", body });
  assert.equal(response.status, 202);
  assert.deepEqual(await put(archiveHash(bundle), file), [400, "The file has another hash"]);
  assert.deepEqual(await put(archiveHash(bundle), new Uint8Array(archive)), [201, "Kept"]);
  assert.deepEqual(await put(archiveHash(bundle), file), [200, "Already kept"]);
  const files = await readdir(join(directory, "0"));
  assert.ok(files.every((name) => /^[0-9a-f]{64}$/.test(name)), "nothing half-written is left");
});

test("a release without genuine evidence is refused", async () => {
  const { bundle, archive } = await newRelease(setting);
  const evidence = concat(bundle.evidence.slice(0, -1), Uint8Array.of(0));
  await assert.rejects(
    HTTP.send(services[0]!.address, { ...bundle, evidence }, archive),
    /The evidence is not the file that was deposited/,
  );
});

test("everything else is refused", async () => {
  const { address } = services[0]!;
  const status = async (path: string, init?: RequestInit) =>
    (await fetch(address + path, init)).status;
  assert.equal(await status("/"), 404);
  assert.equal(await status(`/files/${"0".repeat(64)}`), 404);
  assert.equal(await status("/files/..%2f..%2fetc%2fpasswd"), 404);
  assert.equal(await status(`/files/${"0".repeat(64)}`, { method: "DELETE" }), 404);
  assert.equal(await status("/deposits", { method: "POST", body: "{}" }), 400);
  const large = "x".repeat(300_000);
  assert.equal(await status("/deposits", { method: "POST", body: large }), 413);
});

test("a hostile service can neither flood nor stall those who use it", async () => {
  const server = createServer((request, response) => {
    response.writeHead(request.url!.endsWith("refused") ? 400 : 200);
    if (request.url!.endsWith("stall")) return response.write("x");
    const flood = () => {
      while (!response.destroyed && response.write("x".repeat(1_000)));
    };
    response.on("drain", flood);
    return flood();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const careful = httpTransport(5_000, 500);
  await assert.rejects(careful.download(address, "flood"), /More than 5000 bytes/);
  await assert.rejects(careful.download(address, "refused"), /More than 1000 bytes/);
  await assert.rejects(careful.download(address, "stall"), /timeout/);
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

test("services on the internet must use https", async () => {
  await assert.rejects(HTTP.download("http://example.com", "0".repeat(64)), /must use https/);
});
