// Terms as people write them: see docs/terms.example.json. The contract wants
// seconds and big integers.
import type { Terms } from "./escrow";

const DAY = 86_400;

export function parseTerms(text: string): Terms {
  const json = JSON.parse(text);
  const read = <T>(name: string, type: string): T => {
    const value = json[name];
    if (typeof value !== type) throw new Error(`The terms need "${name}", which must be a ${type}`);
    return value as T;
  };
  const string = (name: string) => read<string>(name, "string");
  const number = (name: string) => read<number>(name, "number");
  const amount = (name: string) => {
    if (!/^\d+$/.test(string(name))) {
      throw new Error(`"${name}" must be a whole number in the token's smallest unit`);
    }
    return BigInt(string(name));
  };
  const days = (name: string) => BigInt(Math.round(number(name) * DAY));
  const endsAt = Date.parse(string("ends_on"));
  if (Number.isNaN(endsAt)) throw new Error('"ends_on" must be a date like 2031-12-31');
  if (!Array.isArray(json.custodians)) throw new Error('"custodians" must be a list of addresses');
  return {
    vendor: string("vendor"),
    customer: string("customer"),
    arbiter: string("arbiter"),
    custodians: json.custodians,
    threshold: number("threshold"),
    origin: { repository: BigInt(number("repository")), workflow: string("workflow") },
    token: string("token"),
    vendor_fee: amount("vendor_fee"),
    custodian_fee: amount("custodian_fee"),
    fee_every: days("fee_every_days"),
    check_in_every: days("check_in_every_days"),
    answer_period: days("answer_period_days"),
    ends_at: BigInt(endsAt / 1000),
  };
}
