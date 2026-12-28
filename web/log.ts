// The steps of a run as a list, with links to the transactions.
import { TESTNET } from "../src/networks";
import type { Step } from "../src/scenario";

export function newLink(text: string, address: string): HTMLAnchorElement {
  const link = document.createElement("a");
  link.href = address;
  link.target = "_blank";
  link.rel = "noreferrer";
  link.textContent = text;
  return link;
}

/** Links to what proves the step: the log of a build, or a transaction. */
export function linksOf({ log, transaction }: Step): HTMLAnchorElement[] {
  const links: HTMLAnchorElement[] = [];
  if (log) links.push(newLink("Log", log));
  if (transaction) links.push(newLink("Transaction", `${TESTNET.explorerUrl}/tx/${transaction}`));
  return links;
}

export function addStep(list: HTMLElement, step: Step): void {
  const { actor, chapter, refusal, text } = step;
  if (chapter) {
    const heading = document.createElement("h3");
    heading.textContent = chapter;
    list.append(heading);
  }
  if (!(list.lastElementChild instanceof HTMLOListElement)) {
    list.append(document.createElement("ol"));
  }
  const item = document.createElement("li");
  const name = document.createElement("b");
  name.textContent = actor;
  item.append(name, ` ${text}. `);
  if (refusal) {
    const reason = document.createElement("span");
    reason.className = "refusal";
    reason.textContent = `Refused: ${refusal.replace(/\.$/, "")}. `;
    item.append(reason);
  }
  item.append(...linksOf(step));
  list.lastElementChild!.append(item);
}
