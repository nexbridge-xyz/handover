import { Buffer } from "buffer";

import { GITHUB } from "../src/evidence";
import { TESTNET } from "../src/networks";
import type { Proof } from "../src/proof";
import type { Scene, Step } from "../src/scenario";

// The Stellar SDK's generated clients expect Node's Buffer.
globalThis.Buffer ??= Buffer;

const CUSTODIAN_TEXT = {
  sealed: "holds a sealed share",
  confirmed: "checked and confirmed",
  unreachable: "offline",
  "handed over": "handed its share over",
};
const VENDOR_TEXT = { present: "checking in", silent: "missed a check-in", gone: "no answer" };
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

const custodians = [...element("custodians").children] as HTMLElement[];
const buttons = [element<HTMLButtonElement>("live"), element<HTMLButtonElement>("recording")];

/** Draws what has changed. */
async function draw({ archive, custodians: changed, source, vendor }: Scene): Promise<void> {
  if (vendor) {
    element("vendor").dataset.state = vendor;
    element("vendor-state").textContent = VENDOR_TEXT[vendor];
  }
  for (const [name, state] of Object.entries(changed ?? {})) {
    const item = custodians.find((candidate) => candidate.dataset.name === name)!;
    item.dataset.state = state;
    item.querySelector("b")!.textContent = CUSTODIAN_TEXT[state];
  }
  const arrived = custodians.filter(({ dataset }) => dataset.state === "handed over").length;
  element("arrived").textContent = String(arrived);
  element("lock-custodians").classList.toggle("turned", arrived >= 2);
  if (archive) {
    element("plate").textContent = "billing-engine 1.0.0";
    element("cipher").textContent = archive;
    element("vault").dataset.state = "locked";
  }
  if (source) {
    const { unpack } = await import("./theatre");
    const files = Object.entries(unpack(source)).filter(([path]) => path.startsWith("src/"));
    element("content").textContent = files.map(([path, text]) => `// ${path}\n${text}`).join("\n");
    element("lock-customer").classList.add("turned");
    element("vault").dataset.state = "open";
  }
}

function reset(): void {
  element("log").replaceChildren();
  element("vault").dataset.state = "empty";
  element("plate").textContent = "Empty";
  element("cipher").textContent = "";
  for (const id of ["lock-customer", "lock-custodians"]) element(id).classList.remove("turned");
  for (const item of custodians) {
    item.dataset.state = "idle";
    item.querySelector("b")!.textContent = "no share yet";
  }
}

function newLink(text: string, address: string): HTMLAnchorElement {
  const link = document.createElement("a");
  link.href = address;
  link.target = "_blank";
  link.rel = "noreferrer";
  link.textContent = text;
  return link;
}

function addStep({ actor, chapter, refusal, text, transaction }: Step, isFailure = false): void {
  if (chapter) {
    const heading = document.createElement("h3");
    heading.textContent = chapter;
    element("log").append(heading, document.createElement("ol"));
  }
  if (!element("log").lastElementChild) element("log").append(document.createElement("ol"));
  const item = document.createElement("li");
  const name = document.createElement("b");
  name.textContent = actor;
  item.append(name, ` ${text}. `);
  if (refusal) {
    const reason = document.createElement("span");
    reason.className = "refusal";
    reason.textContent = `Refused: ${refusal.replace(/\.$/, "")}.`;
    item.append(reason);
  }
  if (transaction) item.append(newLink("Transaction", `${TESTNET.explorerUrl}/tx/${transaction}`));
  item.classList.toggle("failure", isFailure);
  element("log").lastElementChild!.append(item);
}

function show(step: Step): void {
  addStep(step);
  const outcome = step.refusal ? " Refused, as it should be." : "";
  element("now").textContent = `${step.actor} ${step.text}.${outcome}`;
  if (step.scene) void draw(step.scene);
}

/** Runs the scenario on testnet with keys that are made here. */
async function live(): Promise<number> {
  element("origin").textContent = "This run is live. Its keys exist only in this page.";
  const [{ runScenario }, { pageTheatre }] = await Promise.all([
    import("../src/scenario"),
    import("./theatre"),
  ]);
  const { agreement } = await runScenario(TESTNET, TESTNET.contractId, pageTheatre(show));
  return agreement;
}

/** Shows what `npm run demo -- --record` has recorded. */
async function recording(): Promise<number> {
  const [{ default: record }, { packExample }] = await Promise.all([
    import("../docs/evidence.json"),
    import("./theatre"),
  ]);
  const day = new Date(record.recordedAt).toLocaleDateString("en-GB", { dateStyle: "long" });
  element("origin").textContent = `Recorded on ${day}. The links lead to its transactions.`;
  for (const { scene, ...step } of record.steps as Step[]) {
    show({ ...step, scene: scene?.source ? { source: packExample() } : scene });
    const readingTime = 500 + 12 * step.text.length;
    await new Promise((resolve) => setTimeout(resolve, readingTime));
  }
  return record.agreement;
}

async function play(performance: () => Promise<number>): Promise<void> {
  for (const button of buttons) button.disabled = true;
  reset();
  element("record").hidden = false;
  try {
    element<HTMLInputElement>("agreement").value = String(await performance());
    await lookUp();
  } catch (error) {
    addStep({ actor: "This run", text: `stopped: ${(error as Error).message}` }, true);
    element("now").textContent = "The run stopped. The last line below says why.";
  } finally {
    for (const button of buttons) button.disabled = false;
  }
}

async function describe(id: number): Promise<[string, string][]> {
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
    ["Custodians", `${terms.custodians.length}, of whom ${terms.threshold} and the customer open a deposit`],
    ["Built by", terms.origin.workflow],
    ["Deposits", `${agreement.deposits}, protected up to number ${agreement.protected}`],
    ["Last check-in", agreement.last_check_in ? time(agreement.last_check_in) : "Never"],
    ...duties(agreement, stage, now).map(({ who, what, by }): [string, string] => [
      `By ${time(by)}`,
      `the ${who} has to ${what}`,
    ]),
  ];
}

/** Shows what `find` finds, or why it finds nothing. */
async function showRows(id: string, find: Promise<[string, string][]>): Promise<void> {
  const rows = await find.catch((error: Error): [string, string][] => [["Problem", error.message]]);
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

const lookUp = () =>
  showRows("status", describe(Number(element<HTMLInputElement>("agreement").value)));

// The files that the customer of a real agreement and GitHub have published.
const proofs = import.meta.glob<{ default: Proof }>("../docs/github-build.json");
const keys = import.meta.glob<{ default: { on: string; keys: JsonWebKey[] } }>("../docs/github-keys.json");

async function audit(): Promise<[string, string][]> {
  const [{ default: proof }, { default: copied }, { checkProof }, { Escrow }] = await Promise.all([
    Object.values(proofs)[0]!(),
    Object.values(keys)[0]!(),
    import("../src/proof"),
    import("../src/escrow"),
  ]);
  const issuer = { url: GITHUB.url, keys: async () => copied.keys };
  const escrow = new Escrow(TESTNET, TESTNET.contractId);
  const { agreement, deposit, statement } = await checkProof(escrow, proof, issuer);
  const { artifact, commit, recipe, run } = statement;
  return [
    ["Signature", `genuine, by the key that GitHub published on ${copied.on}`],
    ["Built by", agreement.terms.origin.workflow],
    ["Built with", `${recipe.build}, without a network, in ${recipe.image}`],
    ["From commit", commit],
    ["Program", `SHA-256 ${artifact.sha256}`],
    ["Ledger", `agreement ${proof.agreement}, deposit ${proof.deposit}, confirmed by ${deposit.confirmed.length} custodians`],
    ["Log", run],
  ];
}

element("live").addEventListener("click", () => void play(live));
element("recording").addEventListener("click", () => void play(recording));
element("lookup").addEventListener("submit", (event) => {
  event.preventDefault();
  void lookUp();
});
element("audit").hidden = Object.keys(proofs).length === 0;
element("check-proof").addEventListener("click", () => void showRows("proof", audit()));
