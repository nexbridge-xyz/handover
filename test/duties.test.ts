import assert from "node:assert/strict";
import test from "node:test";

import { duties } from "../src/duties";
import { Stage, type Agreement } from "../src/escrow";

const NOW = 1_000_000n;
const AGREEMENT = {
  terms: {
    vendor_fee: 100n,
    custodian_fee: 5n,
    threshold: 2,
    fee_every: 900n,
    check_in_every: 300n,
    answer_period: 70n,
    ends_at: NOW + 5_000n,
  },
  funds: 500n,
  protected: 1,
  last_paid_at: NOW - 100n,
  last_check_in: NOW - 100n,
  requested_at: 0n,
} as Agreement;

function list(changes: Partial<Agreement>, stage = Stage.Protected): string[] {
  return duties({ ...AGREEMENT, ...changes }, stage, NOW).map(
    ({ by, what, who }) => `${by - NOW} ${who}: ${what.split(",")[0]}`,
  );
}

test("in normal times there is a check-in to come and an end date", () => {
  assert.deepEqual(list({}), ["200 vendor: check in", "5000 customer: agree on a new agreement"]);
});

test("a missed check-in lets the customer act", () => {
  const missed = list({ last_check_in: NOW - 400n });
  assert.ok(missed.includes("-100 vendor: check in"));
  assert.ok(missed.includes("-100 customer: ask for the source"));
  const nothingToRelease = list({ last_check_in: NOW - 400n, protected: 0 });
  assert.ok(!nothingToRelease.includes("-100 customer: ask for the source"));
});

test("the vendor hears of a request, and the customer of an open release", () => {
  const requested = list({ requested_at: NOW - 20n }, Stage.ReleaseRequested);
  assert.deepEqual(requested, ["50 vendor: check in"]);
  assert.deepEqual(list({}, Stage.Released), ["0 customer: open the source with `recover`"]);
});

test("the customer hears that the money runs out before the next fee", () => {
  assert.ok(list({ funds: 109n }).includes("800 customer: add funds"));
  assert.ok(!list({ funds: 110n }).join().includes("add funds"));
  assert.ok(list({ funds: 0n, last_paid_at: 0n }).includes("0 customer: add funds"));
});

test("at the start and at the end there is one thing to do", () => {
  assert.deepEqual(list({}, Stage.Proposed), ["0 vendor: accept the terms"]);
  assert.deepEqual(list({}, Stage.Ended), ["0 customer: take the rest of the money back"]);
  assert.deepEqual(list({ funds: 0n }, Stage.Ended), []);
});
