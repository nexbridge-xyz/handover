// Numbers that change over time. Any moment can be drawn directly, so a story that
// is made of them can jump, wait and go on.

/** Tells how far a change has come (0 to 1) after this part of its time (0 to 1). */
export type Ease = (progress: number) => number;

export const even: Ease = (progress) => progress;
export const gentle: Ease = (progress) =>
  progress < 0.5 ? 4 * progress ** 3 : 1 - (2 - 2 * progress) ** 3 / 2;
export const speedUp: Ease = (progress) => progress ** 2;
export const slowDown: Ease = (progress) => 1 - (1 - progress) ** 3;
/** Goes a little too far, and comes back. */
export const overshoot: Ease = (progress) => 1 + (progress - 1) ** 2 * (2.7 * progress - 1);
/** Falls, and bounces twice. */
export const bounce: Ease = (progress) => {
  if (progress < 0.5) return (2 * progress) ** 2;
  if (progress < 0.8) return 1 - 0.12 * (1 - ((progress - 0.65) / 0.15) ** 2);
  return 1 - 0.03 * (1 - ((progress - 0.9) / 0.1) ** 2);
};

interface Change {
  from: number;
  to: number;
  start: number;
  end: number;
  ease: Ease;
}

/** One number. Its changes have to be added in the order in which they happen. */
export class Track {
  private readonly changes: Change[] = [];

  constructor(private readonly first: number) {}

  change(to: number, start: number, seconds = 0, ease: Ease = gentle): void {
    this.changes.push({ from: this.at(start), to, start, end: start + seconds, ease });
  }

  at(time: number): number {
    const change = this.changes.findLast(({ start }) => start <= time);
    if (!change) return this.first;
    const { from, to, start, end, ease } = change;
    return time < end ? from + (to - from) * ease((time - start) / (end - start)) : to;
  }
}

/** How a part of the picture stands. */
export interface Pose {
  x: number;
  y: number;
  /** In degrees. */
  turn: number;
  size: number;
  width: number;
  height: number;
  opacity: number;
}

const AT_REST: Pose = { x: 0, y: 0, turn: 0, size: 1, width: 1, height: 1, opacity: 1 };

/** A part of the picture that moves. */
export class Part {
  private readonly tracks: { [Name in keyof Pose]: Track };
  private transform = "";
  private opacity = NaN;

  constructor(
    private readonly node: SVGElement,
    first: Partial<Pose> = {},
  ) {
    const pose = { ...AT_REST, ...first };
    this.tracks = {
      x: new Track(pose.x),
      y: new Track(pose.y),
      turn: new Track(pose.turn),
      size: new Track(pose.size),
      width: new Track(pose.width),
      height: new Track(pose.height),
      opacity: new Track(pose.opacity),
    };
  }

  to(pose: Partial<Pose>, start: number, seconds = 0, ease?: Ease): this {
    for (const name of Object.keys(pose) as (keyof Pose)[]) {
      this.tracks[name].change(pose[name]!, start, seconds, ease);
    }
    return this;
  }

  /** Flies there in an arc whose top is so high. */
  fly(pose: Partial<Pose>, top: number, start: number, seconds: number): this {
    const { y = this.tracks.y.at(start), ...others } = pose;
    return this.to(others, start, seconds)
      .to({ y: top }, start, seconds / 2, slowDown)
      .to({ y }, start + seconds / 2, seconds / 2, speedUp);
  }

  hop(start: number, height = 30): this {
    const y = this.tracks.y.at(start);
    return this.to({ y: y - height }, start, 0.18, slowDown).to({ y }, start + 0.18, 0.2, speedUp);
  }

  pop(start: number): this {
    return this.to({ size: 0.5 }, start)
      .to({ opacity: 1 }, start, 0.15, even)
      .to({ size: 1 }, start, 0.45, overshoot);
  }

  fade(opacity: number, start: number, seconds = 0.3): this {
    return this.to({ opacity }, start, seconds, even);
  }

  /** `zoom` makes it larger than it is drawn. */
  draw(time: number, zoom = 1): void {
    const value = (name: keyof Pose) => this.tracks[name].at(time);
    const opacity = value("opacity");
    if (opacity !== this.opacity) {
      this.opacity = opacity;
      this.node.setAttribute("opacity", opacity.toFixed(3));
      this.node.toggleAttribute("hidden", opacity < 0.002);
    }
    if (opacity < 0.002) return;
    const size = value("size") * zoom;
    const transform =
      `translate(${value("x").toFixed(1)} ${value("y").toFixed(1)}) ` +
      `rotate(${value("turn").toFixed(1)}) ` +
      `scale(${(size * value("width")).toFixed(3)} ${(size * value("height")).toFixed(3)})`;
    if (transform === this.transform) return;
    this.transform = transform;
    this.node.setAttribute("transform", transform);
  }

  /** Hides a word that an edge of the page would cut. */
  hideIfCut(pageWidth: number): void {
    const { left, right } = this.node.getBoundingClientRect();
    this.node.style.visibility = left < 0 || right > pageWidth ? "hidden" : "visible";
  }
}
