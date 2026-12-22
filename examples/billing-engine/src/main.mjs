import { readFileSync } from "node:fs";
import { invoiceTotal } from "./invoice.mjs";

const invoice = JSON.parse(readFileSync(process.argv[2], "utf8"));
console.log(`${invoice.number}: ${invoiceTotal(invoice.lines)} yen`);
