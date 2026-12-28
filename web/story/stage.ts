// What surrounds the story: the camera, day and night, and a program at work.
import { gentle, Track } from "./timeline";

/** Part of the picture, in its own units. The ground is at y = 0. */
export type View = [left: number, right: number, top: number, bottom: number];

/** Where the picture may be seen, in pixels from the corner of the drawing. */
export interface Frame {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Shows one view on a wide screen, and another one on a tall screen. */
export class Camera {
  private readonly wide: Track[];
  private readonly tall: Track[];

  constructor(wide: View, tall: View) {
    this.wide = wide.map((edge) => new Track(edge));
    this.tall = tall.map((edge) => new Track(edge));
  }

  look({ wide, tall }: { wide?: View; tall?: View }, start: number, seconds = 0.95): void {
    wide?.forEach((edge, i) => this.wide[i]!.change(edge, start, seconds, gentle));
    tall?.forEach((edge, i) => this.tall[i]!.change(edge, start, seconds, gentle));
  }

  /** How the picture has to be moved and scaled so that the view fills the frame. */
  aim(time: number, frame: Frame): { x: number; y: number; scale: number } {
    const edges = frame.width > 1.6 * frame.height ? this.wide : this.tall;
    const [left, right, top, bottom] = edges.map((edge) => edge.at(time)) as View;
    const scale = Math.min(frame.width / (right - left), frame.height / (bottom - top));
    return {
      x: frame.left + frame.width / 2 - (scale * (left + right)) / 2,
      y: frame.top + frame.height - scale * bottom,
      scale,
    };
  }
}

const DAY = {
  sky: "#d3dde6",
  horizon: "#f4f7f8",
  far: "#cdd7df",
  far2: "#dbe3e9",
  ground: "#b9c5ce",
  curb: "#8d9dab",
  wall: "#f7f9fa",
  room: "#e2e9ed",
  floor: "#b6c1ca",
  wire: "#7f92a1",
};
type Colours = typeof DAY;
const DUSK: Colours = {
  sky: "#3d4e61",
  horizon: "#d3b48c",
  far: "#566676",
  far2: "#7a8590",
  ground: "#3d4a55",
  curb: "#26323d",
  wall: "#93a0aa",
  room: "#46545f",
  floor: "#35414b",
  wire: "#6d7f8e",
};
const NIGHT: Colours = {
  sky: "#0b1219",
  horizon: "#1f2c38",
  far: "#16202a",
  far2: "#1a2631",
  ground: "#0f171f",
  curb: "#33424f",
  wall: "#3a4a58",
  room: "#18222c",
  floor: "#111921",
  wire: "#5c6f80",
};

/** Mixes two colours that are written as #rrggbb. */
export function mix(first: string, second: string, share: number): string {
  const channel = (at: number) => {
    const [from, to] = [first, second].map((colour) => parseInt(colour.slice(at, at + 2), 16));
    return Math.round(from! + (to! - from!) * share);
  };
  return `rgb(${channel(1)} ${channel(3)} ${channel(5)})`;
}

/** Colours a part of the page by the hour: 0 is day, 1 is night. */
export function paintSky(element: HTMLElement, hour: number): void {
  const [from, to, share] = hour < 0.5 ? [DAY, DUSK, 2 * hour] : [DUSK, NIGHT, 2 * hour - 1];
  for (const name of Object.keys(from) as (keyof Colours)[]) {
    element.style.setProperty(`--${name}`, mix(from[name], to[name], share));
  }
  // Words change at once, so that they can be read at any hour.
  const [ink, onInk] = hour < 0.31 ? ["#16202b", "#ffffff"] : ["#f1f4f6", "#16202b"];
  element.style.setProperty("--ink", ink!);
  element.style.setProperty("--on-ink", onInk!);
}

/** A program at work: its gears turn, and it makes coins. */
export class Program {
  readonly running = new Track(0);
  readonly broken = new Track(0);
  private angle = 0;
  private readonly gears: Element[];
  private readonly rollers: Element[];
  private readonly coins: Element[];

  constructor(
    private readonly town: SVGElement,
    private readonly name: string,
  ) {
    this.gears = [this.find("gear-1"), this.find("gear-2")];
    this.rollers = [...town.querySelectorAll(`.${name}-roller`)];
    this.coins = [...town.querySelectorAll(`.${name}-coin`)];
  }

  /** `elapsed` is the time since the last picture. The gears also turn while the story waits. */
  draw(time: number, elapsed: number): void {
    const speed = this.running.at(time);
    this.angle += speed * elapsed * 80;
    const turn = (element: Element, degrees: number) =>
      element.setAttribute("transform", `rotate(${degrees.toFixed(1)})`);
    turn(this.gears[0]!, this.angle);
    // The second gear has 8 teeth, the first one has 10.
    turn(this.gears[1]!, 22 - (this.angle * 10) / 8);
    turn(this.find("needle"), 75 * speed - 55 + 5 * Math.sin(this.angle / 9));
    for (const roller of this.rollers) turn(roller, 2 * this.angle);
    this.find("glow").setAttribute("opacity", (0.9 * speed).toFixed(2));
    this.coins.forEach((coin, i) => {
      const x = ((84 * i + this.angle) % 504) - 252;
      coin.setAttribute("transform", `translate(${x.toFixed(1)} -25)`);
      coin.setAttribute("opacity", Math.min(1, (252 - Math.abs(x)) / 30).toFixed(2));
      // It goes in as metal, and comes out as money.
      coin.querySelector(".gold")!.toggleAttribute("hidden", x < 0);
    });
    this.town
      .querySelector(`#${this.name}-alarm`)
      ?.setAttribute("opacity", this.broken.at(time).toFixed(2));
  }

  private find(part: string): Element {
    return this.town.querySelector(`#${this.name}-${part}`)!;
  }
}
