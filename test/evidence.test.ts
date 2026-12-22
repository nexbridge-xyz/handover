import assert from "node:assert/strict";
import test from "node:test";

import { sha256, sha256Hex, toHex } from "../src/bytes";
import { decrypt, encrypt } from "../src/envelope";
import {
  audience,
  verifyConfirmed,
  verifyEvidence,
  type Expected,
  type Statement,
} from "../src/evidence";
import { decodeBundle, encodeBundle, openKeyPart } from "../src/release";
import { StandInIssuer } from "../src/stand-in";
import { BUILD, COMMIT, expectedFrom, newRelease, newSetting, type Setting } from "./fixtures";

const setting = await newSetting();
const { bundle } = await newRelease(setting);
const genuine = expectedFrom(setting, bundle);
const evidenceKey = await keyOfEvidence(setting);

async function keyOfEvidence({ escrow, customer }: Setting): Promise<Uint8Array> {
  const context = {
    ...escrow.place(bundle.agreement),
    archive: toHex(bundle.sealed.release.archive_hash),
    holder: customer.address,
  };
  const { customer_part } = bundle.sealed;
  return (await openKeyPart(customer_part, customer.identity, context)).evidenceKey;
}

/** Evidence that somebody changed and then deposited, so that its hash is right. */
async function forge(changes: {
  statement?: Partial<Statement>;
  /** Claims in a token that the issuer signs for the changed statement. */
  claims?: Record<string, unknown>;
  header?: object;
  issuer?: StandInIssuer;
  /** Keeps the genuine token instead of asking for a new one. */
  keepToken?: boolean;
}): Promise<{ file: Uint8Array; expected: Expected }> {
  const { terms, issuer } = setting;
  const original = JSON.parse(
    new TextDecoder().decode(await decrypt(evidenceKey, bundle.evidence)),
  );
  const statement = JSON.stringify({ ...JSON.parse(original.statement), ...changes.statement });
  const claims = { ...issuer.claims(terms.origin, await audience(statement)), ...changes.claims };
  const token = changes.keepToken
    ? original.token
    : await (changes.issuer ?? issuer).sign(claims, changes.header);
  const plain = new TextEncoder().encode(JSON.stringify({ statement, token }));
  const file = await encrypt(evidenceKey, plain);
  const release = { ...genuine.sealed.release, evidence_hash: Buffer.from(await sha256(file)) };
  return { file, expected: { ...genuine, sealed: { ...genuine.sealed, release } } };
}

async function assertRefused(changes: Parameters<typeof forge>[0], reason: RegExp): Promise<void> {
  const { file, expected } = await forge(changes);
  await assert.rejects(verifyEvidence(file, evidenceKey, expected, setting.issuer), reason);
}

test("genuine evidence gives the statement", async () => {
  const statement = await verifyEvidence(bundle.evidence, evidenceKey, genuine, setting.issuer);
  assert.equal(statement.version, "1.4.2");
  assert.equal(statement.commit, BUILD.commit);
  assert.deepEqual(statement.recipe, BUILD.recipe);
  assert.equal(statement.artifact.sha256, await sha256Hex(BUILD.software));
  const { file, expected } = await forge({});
  await verifyEvidence(file, evidenceKey, expected, setting.issuer);
});

test("every custodian and the customer can read the evidence, and nobody else", async () => {
  const { terms, escrow, custodians, customer } = setting;
  const { release, shares, customer_part } = bundle.sealed;
  const context = (address: string) => ({
    ...escrow.place(bundle.agreement),
    archive: toHex(release.archive_hash),
    holder: address,
  });
  for (const [i, { address, identity }] of custodians.entries()) {
    const opened = await openKeyPart(shares[i]!.sealed, identity, context(address));
    assert.deepEqual(opened.evidenceKey, evidenceKey);
    assert.equal(toHex(await sha256(opened.part)), toHex(shares[i]!.commitment));
  }
  assert.equal(terms.custodians.length, 3);
  const [custodian] = custodians;
  const other = openKeyPart(customer_part, custodian!.identity, context(customer.address));
  await assert.rejects(other, /not in this identity file/);
});

test("a bundle survives the way to the custodians", () => {
  assert.deepEqual(decodeBundle(encodeBundle(bundle)), bundle);
  assert.throws(() => decodeBundle('{"format":"something else"}'), /not a bundle/);
  assert.throws(() => decodeBundle("nonsense"), /not a bundle/);
});

test("a token from anyone but the issuer is refused", async () => {
  const impostor = await StandInIssuer.create();
  await assertRefused({ issuer: impostor }, /signature is wrong/);
  await assertRefused({ header: { alg: "none" } }, /signed with none/);
  await assertRefused({ header: { alg: "HS256" } }, /signed with HS256/);
  await assertRefused({ header: { kid: "another" } }, /does not publish the key/);
  await assertRefused({ claims: { iss: "https://example.com" } }, /another issuer/);
});

test("a token for anything else is refused", async () => {
  await assertRefused({ claims: { aud: "sts.amazonaws.com" } }, /another audience/);
  await assertRefused({ claims: { repository_id: "7" } }, /another repository/);
  await assertRefused({ claims: { runner_environment: "self-hosted" } }, /another runner/);
  const ref = `owner/handover/.github/workflows/deposit.yml@${"0".repeat(40)}`;
  await assertRefused({ claims: { job_workflow_ref: ref } }, /another workflow:/);
  await assertRefused({ claims: { job_workflow_sha: "0".repeat(40) } }, /another workflow commit/);
  await assertRefused({ claims: { job_workflow_ref: undefined } }, /another workflow:/);
  assert.equal(setting.terms.origin.workflow.endsWith(COMMIT), true);
});

test("an old build is refused", async () => {
  const now = Math.floor(Date.now() / 1000);
  await assertRefused({ claims: { iat: now - 8 * 86_400 } }, /week before/);
  await assertRefused({ claims: { iat: now + 2 * 3_600 } }, /week before/);
  await assertRefused({ claims: { iat: undefined } }, /week before/);
});

test("a statement that was changed after GitHub signed it is refused", async () => {
  const artifact = { sha256: "00".repeat(32), bytes: 1 };
  await assertRefused({ statement: { artifact }, keepToken: true }, /another audience/);
});

test("a statement about another deposit is refused", async () => {
  await assertRefused({ statement: { network: "another" } }, /another network/);
  await assertRefused({ statement: { contract: "another" } }, /another contract/);
  await assertRefused({ statement: { agreement: 8 } }, /another agreement/);
  await assertRefused({ statement: { version: "1.4.3" } }, /another version/);
  await assertRefused({ statement: { archive: "00".repeat(32) } }, /another archive/);
  await assertRefused({ statement: { sealed: "00".repeat(32) } }, /another set of sealed/);
  const format = "handover statement v0" as Statement["format"];
  await assertRefused({ statement: { format } }, /another format/);
});

test("key parts that were swapped after the build are refused", async () => {
  const other = (await newRelease(setting)).bundle.sealed;
  const { file, expected } = await forge({});
  const verify = (sealed: Partial<Expected["sealed"]>) =>
    verifyEvidence(
      file,
      evidenceKey,
      { ...expected, sealed: { ...expected.sealed, ...sealed } },
      setting.issuer,
    );
  await assert.rejects(verify({ customer_part: other.customer_part }), /another set of sealed/);
  await assert.rejects(verify({ shares: other.shares }), /another set of sealed/);
  const [first, ...rest] = expected.sealed.shares;
  const shares = [{ ...first!, commitment: Buffer.alloc(32) }, ...rest];
  await assert.rejects(verify({ shares }), /another set of sealed/);
});

test("evidence that was not deposited, or that does not open, is refused", async () => {
  const { issuer } = setting;
  const changed = Uint8Array.from(bundle.evidence);
  changed[40]! ^= 1;
  await assert.rejects(
    verifyEvidence(changed, evidenceKey, genuine, issuer),
    /not the file that was deposited/,
  );
  const wrongKey = verifyEvidence(bundle.evidence, new Uint8Array(32), genuine, issuer);
  await assert.rejects(wrongKey, /does not open/);
});

test("without the issuer's key, a confirmed statement still has to match", async () => {
  const later = { url: setting.issuer.url, keys: async () => [] };
  await assert.rejects(
    verifyEvidence(bundle.evidence, evidenceKey, genuine, later),
    /does not publish the key/,
  );
  const checked = await verifyConfirmed(bundle.evidence, evidenceKey, genuine, later);
  assert.equal(checked.statement.version, "1.4.2");
  assert.equal(checked.signatureChecked, false);
  const changed = await forge({ statement: { agreement: 8 } });
  await assert.rejects(
    verifyConfirmed(changed.file, evidenceKey, changed.expected, later),
    /another agreement/,
  );
  const forged = await forge({ issuer: await StandInIssuer.create() });
  await assert.rejects(
    verifyConfirmed(forged.file, evidenceKey, forged.expected, setting.issuer),
    /signature is wrong/,
  );
});
