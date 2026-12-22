import assert from "node:assert/strict";
import test from "node:test";

import { invoiceTotal } from "../src/invoice.mjs";

test("each tax rate is rounded once", () => {
  const lines = [
    { quantity: 3, unitPrice: 105 },
    { quantity: 1, unitPrice: 104 },
    { quantity: 2, unitPrice: 98, rate: "reduced" },
  ];
  // 419 + 41 at 10 percent, 196 + 15 at 8 percent
  assert.equal(invoiceTotal(lines), 671);
});
