// Plays the story: to its end, or to a moment at which it has to wait.
import type { Frame } from "./stage";
import type { Story } from "./story";

export class Player {
  private time = 0;
  private goal = 0;
  private last = 0;
  private request = 0;
  private isPaused = false;
  private isInView = true;
  private frame: Frame = { left: 0, top: 0, width: 1, height: 1 };
  /** Then the picture stands still, and goes from one moment to the next at once. */
  readonly isStill = matchMedia("(prefers-reduced-motion: reduce)").matches;

  /** The story keeps what matters inside `frame`. `onDraw` hears the time of each picture. */
  constructor(
    private readonly story: Story,
    page: HTMLElement,
    frame: HTMLElement,
    private readonly onDraw: (time: number) => void,
  ) {
    const observer = new ResizeObserver(() => {
      const [outer, inner] = [page.getBoundingClientRect(), frame.getBoundingClientRect()];
      const { width, height } = inner;
      this.frame = { left: inner.left - outer.left, top: inner.top - outer.top, width, height };
      this.draw(0);
    });
    observer.observe(page);
    observer.observe(frame);
    new IntersectionObserver(([entry]) => {
      this.isInView = entry!.isIntersecting;
      this.run();
    }).observe(page);
  }

  get paused(): boolean {
    return this.isPaused;
  }

  set paused(isPaused: boolean) {
    this.isPaused = isPaused;
    this.run();
    this.draw(0);
  }

  get isAtGoal(): boolean {
    return this.time >= this.goal;
  }

  /** Goes on to this moment, and waits there. */
  playTo(goal: number): void {
    this.goal = goal;
    if (this.isStill) this.jumpTo(goal);
    this.paused = false;
  }

  jumpTo(time: number): void {
    this.time = time;
    this.draw(0);
  }

  private draw(elapsed: number): void {
    this.story.draw(this.time, elapsed, this.frame);
    this.onDraw(this.time);
  }

  private run(): void {
    cancelAnimationFrame(this.request);
    if (this.isStill || this.isPaused || !this.isInView) return;
    this.last = performance.now();
    const next = (now: number) => {
      // After a break, for example in another tab, it goes on where it was.
      const elapsed = Math.min(0.1, Math.max(0, now - this.last) / 1000);
      this.last = now;
      if (!this.isAtGoal) this.time = Math.min(this.goal, this.time + elapsed);
      this.draw(elapsed);
      this.request = requestAnimationFrame(next);
    };
    this.request = requestAnimationFrame(next);
  }
}
