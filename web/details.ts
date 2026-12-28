// The page with the details: checks the recorded run, and looks up agreements.
import record from "../docs/recorded-run/steps.json";
import { TESTNET } from "../src/networks";
import type { Step } from "../src/scenario";
import "./buffer";
import { addStep, newLink } from "./log";
import type { Rows } from "./recorded";

const STAGE_TEXT = [
  "Proposed to the vendor",
  "Waiting for a deposit",
  "Protected",
  "Release requested",
  "Released to the customer",
  "Ended",
];

function element<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

/** Shows what `find` finds, or why it finds nothing. */
async function showRows(id: string, find: Promise<Rows>): Promise<void> {
  const rows = await find.catch((error: Error): Rows => [["Problem", error.message]]);
  element(id).replaceChildren(
    ...rows.flatMap(([name, value]) => {
      const term = document.createElement("dt");
      const detail = document.createElement("dd");
      term.textContent = name;
      detail.append(value.startsWith("https://") ? newLink(value, value) : value);
      return [term, detail];
    }),
  );
}

async function checkProof(): Promise<Rows> {
  return (await import("./recorded")).checkAsAuditor();
}

async function openSource(): Promise<Rows> {
  const { rows, source } = await (await import("./recorded")).openAsCustomer();
  element("source").textContent = source;
  element("source").hidden = false;
  return rows;
}

async function describe(id: number): Promise<Rows> {
  const [{ Escrow }, { duties }] = await Promise.all([
    import("../src/escrow"),
    import("../src/duties"),
  ]);
  const escrow = new Escrow(TESTNET, TESTNET.contractId);
  const [agreement, stage] = await Promise.all([escrow.agreement(id), escrow.stage(id)]);
  const { terms } = agreement;
  const time = (seconds: bigint) => new Date(Number(seconds) * 1000).toLocaleString("en-GB");
  const now = BigInt(Math.floor(Date.now() / 1000));
  return [
    ["Stage", STAGE_TEXT[stage]!],
    ["Vendor", terms.vendor],
    ["Customer", terms.customer],
    [
      "Custodians",
      `${terms.custodians.length}, of whom ${terms.threshold} and the customer open a deposit`,
    ],
    ["Built by", terms.origin.workflow],
    ["Deposits", `${agreement.deposits}, protected up to number ${agreement.protected}`],
    ["Last check-in", agreement.last_check_in ? time(agreement.last_check_in) : "Never"],
    ...duties(agreement, stage, now).map(({ who, what, by }): [string, string] => [
      by > now ? `By ${time(by)}` : "Now",
      `the ${who} has to ${what}`,
    ]),
  ];
}

const day = new Date(record.recordedAt).toLocaleDateString("en-GB", { dateStyle: "long" });
element("origin").textContent =
  `This run was recorded on testnet on ${day}. GitHub built and signed its release. All other ` +
  "parties were made up, so you can have what they had.";
for (const step of record.steps as Step[]) addStep(element("log"), step);
element<HTMLInputElement>("agreement").value = String(record.agreement);

element("check-proof").addEventListener("click", () => void showRows("proof", checkProof()));
element("open-source").addEventListener("click", () => void showRows("opened", openSource()));
element("lookup").addEventListener("submit", (event) => {
  event.preventDefault();
  void showRows("status", describe(Number(element<HTMLInputElement>("agreement").value)));
});
