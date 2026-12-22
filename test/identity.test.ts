import assert from "node:assert/strict";
import test from "node:test";

import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

import { sha256, sha256Hex } from "../src/bytes";
import { Identity, profileMessage } from "../src/identity";
import { TESTNET } from "../src/networks";

const PLACE = {
  networkPassphrase: TESTNET.passphrase,
  contractId: "CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526",
  owner: "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7",
};

// contracts/handover/src/test.rs holds the same digest for the same input.
test("the signed message is the one that the contract checks", async () => {
  const message = profileMessage(PLACE, {
    revision: 2,
    encryption_key: Buffer.alloc(1216, 3),
    signing_key: Buffer.alloc(1952, 4),
    service: "https://custodian.example",
  });
  assert.equal(
    await sha256Hex(message),
    "1d08bc4c74af2dc69447c10b00a5ca0cd0797a14decb67872276bcfcc7a7f511",
  );
});

test("the keys of one revision sign the next profile", () => {
  const identity = Identity.generate().withRevision(2);
  const next = identity.profile(2, "");
  const signature = identity.signProfile(PLACE, next);
  const message = profileMessage(PLACE, next);
  const context = new TextEncoder().encode("handover/profile/v1");
  const signedBy = (revision: number) =>
    ml_dsa65.verify(signature, message, identity.profile(revision, "").signing_key, { context });
  assert.equal(signedBy(1), true);
  assert.equal(signedBy(2), false);
});

test("an identity file survives saving, and old keys stay in it", async () => {
  const first = Identity.generate();
  const oldKey = first.profile(1, "").encryption_key;
  const second = Identity.parse(first.withRevision(2).toString());
  assert.deepEqual(second.profile(1, "").encryption_key, oldKey);
  assert.notDeepEqual(second.profile(2, "").encryption_key, oldKey);
  const found = await second.encryptionKey(await sha256(oldKey));
  assert.deepEqual(Buffer.from(found.publicKey), oldKey);
  assert.equal(second.withRevision(2).toString(), second.toString());
});

test("a key or a file that is not known is refused", async () => {
  const identity = Identity.generate();
  await assert.rejects(identity.encryptionKey(new Uint8Array(32)), /not in this identity file/);
  assert.throws(() => identity.profile(2, ""), /no keys for revision 2/);
  assert.throws(() => Identity.parse("{}"), /not an identity file/);
  const short = '{"format":"handover identity v1","keys":[{"encryption":"00","signing":"00"}]}';
  assert.throws(() => Identity.parse(short), /not an identity file/);
});
