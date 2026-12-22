// `npm run demo [-- --record]`: runs the scenario on testnet with throwaway
// keys. `--record` also writes the transactions to docs/evidence.json.
import { writeFile } from "node:fs/promises";

import { TESTNET } from "./networks";
import { runScenario, type Step } from "./scenario";

const MARKS = { done: "✓", refused: "✗ refused", info: " " } as const;

const contractId = process.env.HANDOVER_CONTRACT ?? TESTNET.contractId;
const steps: Step[] = [];
const result = await runScenario(TESTNET, contractId, (step) => {
  steps.push(step);
  console.log(`${MARKS[step.kind]} ${step.text}`);
  if (step.hash) console.log(`    ${TESTNET.explorerUrl}/tx/${step.hash}`);
});
console.log(`\nContract  ${TESTNET.explorerUrl}/contract/${result.contract}`);

if (process.argv.includes("--record")) {
  const evidence = { network: TESTNET.name, recordedAt: new Date().toISOString(), ...result, steps };
  const file = new URL("../docs/evidence.json", import.meta.url);
  await writeFile(file, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log("Wrote docs/evidence.json");
}
