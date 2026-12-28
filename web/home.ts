// The front page: the story as a moving picture, which can also follow a real run.
import { TESTNET } from "../src/networks";
import type { Scene, Step } from "../src/scenario";
import "./buffer";
import { addStep, linksOf } from "./log";
import { Player } from "./story/player";
import { CHAPTERS, END, MOMENTS, Story, type Moment } from "./story/story";
import town from "./story/town.svg?raw";

function element<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

const hero = element("hero");
const pause = element<HTMLButtonElement>("pause");
const liveButton = element<HTMLButtonElement>("live");
const chapters = [...element("chapters").children] as HTMLElement[];
const chapterButtons = chapters.map((chapter) => chapter.querySelector("button")!);

hero.insertAdjacentHTML("afterbegin", town);
const story = new Story(hero.querySelector("svg")!, hero);
const player = new Player(story, hero, element("frame"), (time) => {
  const current = CHAPTERS.findLastIndex((start) => start <= time);
  chapters.forEach((chapter, i) => {
    const [start, end] = [CHAPTERS[i]!, CHAPTERS[i + 1] ?? END];
    const progress = Math.min(1, Math.max(0, (time - start) / (end - start)));
    chapter.style.setProperty("--progress", progress.toFixed(3));
    if (i === current) chapter.setAttribute("aria-current", "step");
    else chapter.removeAttribute("aria-current");
  });
  const state = player.paused ? "Play" : time >= END ? "Play again" : "Pause";
  if (pause.ariaLabel !== state) pause.ariaLabel = state;
});

function playFrom(chapter: number): void {
  if (player.isStill) return player.jumpTo((CHAPTERS[chapter + 1] ?? END) - 0.1);
  player.jumpTo(CHAPTERS[chapter]!);
  player.playTo(END);
}

/** Tells how far the picture may go while a real run is going on. */
class Follower {
  private confirmed = 0;
  private handedOver = 0;
  private missedCheckIns = 0;
  private furthest = 0;

  follow({ archive, custodians = {}, source, vendor }: Scene): void {
    const states = Object.values(custodians);
    if (states.includes("confirmed")) this.confirmed++;
    if (states.includes("handed over")) this.handedOver++;
    if (vendor === "silent") this.missedCheckIns++;
    if (archive) this.reach("in the safe");
    if (this.confirmed === 2) this.reach("vendor paid");
    if (this.missedCheckIns === 1) {
      this.reach(vendor === "present" ? "checked in" : "check-in due");
    }
    if (this.missedCheckIns === 2) this.reach("bankrupt");
    if (vendor === "gone") this.reach("release opened");
    if (this.handedOver === 2) this.reach("shares joined");
    if (source) this.reach("source received");
  }

  reach(moment: Moment): void {
    this.furthest = Math.max(this.furthest, MOMENTS[moment]);
    player.playTo(this.furthest);
  }
}

/** Runs the scenario on testnet with keys that are made here. The picture follows it. */
async function runLive(): Promise<void> {
  const follower = new Follower();
  const now = element("now");
  const show = (step: Step) => {
    addStep(element("log"), step);
    const outcome = step.refusal ? " Refused, as it should be." : "";
    now.replaceChildren(`${step.actor} ${step.text}.${outcome} `, ...linksOf(step));
    if (step.scene) follower.follow(step.scene);
  };
  liveButton.disabled = pause.disabled = true;
  liveButton.textContent = "Running";
  for (const button of chapterButtons) button.disabled = true;
  now.textContent = "Six new accounts on testnet, each with its own keys. This takes a moment.";
  element("log").replaceChildren();
  element("record").hidden = false;
  player.jumpTo(0);
  follower.reach("has a program");
  try {
    const [{ runScenario }, { pageTheatre }] = await Promise.all([
      import("../src/scenario"),
      import("./theatre"),
    ]);
    const { agreement } = await runScenario(TESTNET, TESTNET.contractId, await pageTheatre(show));
    now.textContent = `Done. Agreement ${agreement} is on testnet, with every transaction below.`;
  } catch (error) {
    show({ actor: "This run", text: `stopped: ${(error as Error).message}` });
  } finally {
    liveButton.disabled = pause.disabled = false;
    liveButton.textContent = "Run it live";
    for (const button of chapterButtons) button.disabled = false;
  }
}

chapterButtons.forEach((button, i) => button.addEventListener("click", () => playFrom(i)));
pause.addEventListener("click", () => {
  if (player.isAtGoal) playFrom(0);
  else player.paused = !player.paused;
});
liveButton.addEventListener("click", () => void runLive());
playFrom(0);
