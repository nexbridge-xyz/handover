import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { parseTerms } from "../src/terms";

const EXAMPLE = await readFile(new URL("../docs/terms.example.json", import.meta.url), "utf8");

function change(changes: Record<string, unknown>): string {
  return JSON.stringify({ ...JSON.parse(EXAMPLE), ...changes });
}

test("days and dates become seconds, and amounts big integers", () => {
  const terms = parseTerms(EXAMPLE);
  assert.equal(terms.vendor_fee, 10_000_000_000n);
  assert.equal(terms.check_in_every, 2_592_000n);
  assert.equal(terms.ends_at, BigInt(Date.UTC(2031, 11, 31) / 1000));
  assert.equal(terms.origin.repository, 123_456_789n);
  assert.equal(parseTerms(change({ answer_period_days: 0.5 })).answer_period, 43_200n);
});

test("a mistake is named", () => {
  assert.throws(() => parseTerms(change({ vendor: undefined })), /need "vendor", which must be a string/);
  assert.throws(() => parseTerms(change({ vendor_fee: 5 })), /"vendor_fee", which must be a string/);
  assert.throws(() => parseTerms(change({ vendor_fee: "1.5" })), /must be a whole number/);
  assert.throws(() => parseTerms(change({ ends_on: "soon" })), /must be a date/);
  assert.throws(() => parseTerms(change({ custodians: "G" })), /must be a list/);
});
