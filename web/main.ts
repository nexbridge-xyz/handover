import { Buffer } from "buffer";

import type { AgreementStatus } from "../src/escrow";
import { TESTNET } from "../src/networks";
import type { CustodianState, Scene, Step } from "../src/scenario";

// The Stellar SDK's generated clients expect Node's Buffer.
globalThis.Buffer ??= Buffer;

const CUSTODIAN_TEXT: Record<CustodianState, string> = {
  holding: "holds a share",
  confirmed: "checked its share",
  unreachable: "unreachable",
  "passed-on": "passed its share on",
};
const VENDOR_TEXT = { present: "checking in", silent: "missed a check-in", gone: "no answer" };
const STAGE_TEXT = [
  "Waiting for a confirmed deposit",
  "Protected",
  "Release requested",
  "Released to the customer",
  "Closed",
];
const SHOWN_BYTES = 416;

function element<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

const custodianItems = [...element("custodians").children] as HTMLElement[];
const sockets = [element("socket-1"), element("socket-2")];

function show({ vendor, custodians, file }: Scene): void {
  if (vendor) {
    element("vendor").dataset.state = vendor;
    element("vendor-state").textContent = VENDOR_TEXT[vendor];
  }
  for (const [index, state] of Object.entries(custodians ?? {})) {
    const item = custodianItems[Number(index)]!;
    item.dataset.state = state;
    item.querySelector("b")!.textContent = CUSTODIAN_TEXT[state];
  }
  const arrived = custodianItems.filter((item) => item.dataset.state === "passed-on").length;
  sockets.forEach((socket, i) => socket.classList.toggle("filled", i < arrived));
  if (file) {
    element("file").dataset.state = file.readable ? "readable" : "sealed";
    element("file-state").textContent = file.readable
      ? "What the customer holds: the source code"
      : "What the customer holds: an encrypted file";
    element("file-content").textContent = file.readable
      ? new TextDecoder().decode(file.content)
      : Buffer.from(file.content.slice(0, SHOWN_BYTES)).toString("hex");
  }
}

function addStep(step: Omit<Step, "kind"> & { kind: Step["kind"] | "failed" }): void {
  const item = document.createElement("li");
  item.className = step.kind;
  item.textContent = step.text;
  if (step.hash) {
    const link = document.createElement("a");
    link.href = `${TESTNET.explorerUrl}/tx/${step.hash}`;
    link.target = "_blank";
    link.rel = "noreferrer";
    link.textContent = "View transaction";
    item.append(link);
  }
  element("log").append(item);
}

async function run(): Promise<void> {
  const button = element<HTMLButtonElement>("run");
  button.disabled = true;
  button.textContent = "Running…";
  element("record").hidden = false;
  element("log").replaceChildren();
  sockets.forEach((socket) => socket.classList.remove("filled"));
  try {
    const { runScenario } = await import("../src/scenario");
    const { agreement } = await runScenario(TESTNET, TESTNET.contractId, addStep, show);
    element<HTMLInputElement>("agreement").value = String(agreement);
    await lookUp();
  } catch (error) {
    addStep({ kind: "failed", text: (error as Error).message });
  } finally {
    button.disabled = false;
    button.textContent = "Run it again";
  }
}

function describe({ stage, agreement, protectedDeposit }: AgreementStatus): [string, string][] {
  const { terms } = agreement;
  const time = (seconds: bigint) => new Date(Number(seconds) * 1000).toLocaleString("en-GB");
  return [
    ["Stage", STAGE_TEXT[stage]!],
    ["Vendor", terms.vendor],
    ["Customer", terms.customer],
    ["Protected", protectedDeposit?.release.version ?? "Nothing yet"],
    ["Last check-in", time(agreement.last_check_in)],
    ["Next one due", time(agreement.last_check_in + terms.check_in_every)],
    ["Custodians", `${terms.threshold} of ${terms.custodians.length} open the archive`],
    ["Shares passed on", String(agreement.handed_over.length)],
  ];
}

async function lookUp(): Promise<void> {
  const id = Number(element<HTMLInputElement>("agreement").value);
  let rows: [string, string][];
  try {
    const { Escrow } = await import("../src/escrow");
    rows = describe(await new Escrow(TESTNET, TESTNET.contractId).status(id));
  } catch (error) {
    rows = [["Not found", (error as Error).message]];
  }
  element("status").replaceChildren(
    ...rows.flatMap(([name, value]) => {
      const term = document.createElement("dt");
      const detail = document.createElement("dd");
      term.textContent = name;
      detail.textContent = value;
      return [term, detail];
    }),
  );
}

element("run").addEventListener("click", () => void run());
element("lookup").addEventListener("submit", (event) => {
  event.preventDefault();
  void lookUp();
});
