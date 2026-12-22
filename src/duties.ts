// What somebody has to do in an agreement, and by when.
import { Stage, type Agreement } from "./escrow";

export interface Duty {
  who: "vendor" | "customer";
  what: string;
  /** Unix time in seconds. */
  by: bigint;
}

export function duties(agreement: Agreement, stage: Stage, now: bigint): Duty[] {
  const { funds, last_check_in, last_paid_at, protected: latest, requested_at, terms } = agreement;
  const nextCheckIn = last_check_in + terms.check_in_every;
  switch (stage) {
    case Stage.Proposed:
      return [{ who: "vendor", what: "accept the terms, or tell the customer why not", by: now }];
    case Stage.ReleaseRequested: {
      const by = requested_at + terms.answer_period;
      return [{ who: "vendor", what: "check in, or the source goes to the customer", by }];
    }
    case Stage.Released:
      return [{ who: "customer", what: "open the source with `recover`", by: now }];
    case Stage.Ended:
      return funds > 0n ? [{ who: "customer", what: "take the rest of the money back", by: now }] : [];
  }
  const list: Duty[] = [
    { who: "vendor", what: "check in", by: nextCheckIn },
    { who: "customer", what: "agree on a new agreement, because this one ends", by: terms.ends_at },
  ];
  if (latest === 0) {
    list.push({ who: "vendor", what: "deposit a release that the custodians confirm", by: now });
  } else if (nextCheckIn < now) {
    const what = "ask for the source, because the vendor has missed its check-in";
    list.push({ who: "customer", what, by: nextCheckIn });
  }
  const cost = terms.vendor_fee + terms.custodian_fee * BigInt(terms.threshold);
  if (funds < cost) {
    const by = last_paid_at === 0n ? now : last_paid_at + terms.fee_every;
    list.push({ who: "customer", what: "add funds, or the next deposit is not paid", by });
  }
  return list;
}
