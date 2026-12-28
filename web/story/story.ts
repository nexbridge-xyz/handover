// The story of a handover: what moves in the town, and when.
import { Camera, mix, paintSky, Program, type Frame } from "./stage";
import {
  bounce,
  even,
  gentle,
  overshoot,
  Part,
  slowDown,
  speedUp,
  Track,
  type Pose,
} from "./timeline";

/** Seconds at which the chapters begin, and the last one ends. */
export const CHAPTERS = [0, 5.6, 13, 20.6, 28.2, 35.4] as const;
export const END = 47;

/** Moments at which a real run can make the picture wait. */
export const MOMENTS = {
  "has a program": 5.5,
  "in the safe": 20.5,
  "vendor paid": 24.1,
  "check-in due": 25,
  "checked in": 26.2,
  bankrupt: 35.3,
  "release opened": 39.4,
  "shares joined": 40.45,
  "source received": END,
};
export type Moment = keyof typeof MOMENTS;

/** Where the sheet with the source hangs. */
const AT_VENDOR = { x: -82, y: -168, size: 0.72 };
const IN_ROOM = { x: 464, y: -225, size: 0.459 };
const IN_SAFE = { x: 1075, y: -171, size: 0.798 };
const AT_YOURS = { x: 1864, y: -206, size: 0.5 };
const YOUR_KEYHOLE = { x: 1008.5, y: -110 };
const THEIR_KEYHOLE = { x: 1141.5, y: -110 };
const ABOVE_SAFE = { x: 1075, y: -560 };
const CUSTODIANS = [976, 1075, 1174];
/** How far the middle of each piece is from the middle of the key. */
const PIECES = [-52, 11, 52];

/** Lets the town tell the story. The colours go to `page`, which has to contain the town. */
export class Story {
  private readonly parts: Part[] = [];
  private readonly words: Part[] = [];
  private readonly camera = new Camera([-290, 990, -455, 85], [-250, 975, -430, 85]);
  private readonly hour = new Track(0);
  private readonly unplugged = new Track(0);
  /** How much time the vendor has left to check in: 1 is all of it. */
  private readonly timeLeft = new Track(1);
  private readonly program: Program;
  private readonly build: Program;

  constructor(
    private readonly town: SVGSVGElement,
    private readonly page: HTMLElement,
  ) {
    this.program = new Program(town, "program");
    this.build = new Program(town, "build");
    this.tell();
  }

  /** Draws this moment. The picture's view goes into the frame. */
  draw(time: number, elapsed: number, frame: Frame): void {
    const { x, y, scale } = this.camera.aim(time, frame);
    this.find("world").setAttribute(
      "transform",
      `translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${scale.toFixed(4)})`,
    );
    for (const part of this.parts) part.draw(time);
    for (const word of this.words) {
      word.draw(time, Math.max(1, 0.46 / scale));
      word.hideIfCut(this.page.clientWidth);
    }
    this.program.draw(time, elapsed);
    this.build.draw(time, elapsed);
    const hour = this.hour.at(time);
    paintSky(this.page, hour);
    this.find("stars").setAttribute("opacity", Math.max(0, 1.6 * hour - 0.6).toFixed(2));
    this.find("clouds").setAttribute("opacity", (0.85 * (1 - hour) ** 2).toFixed(2));
    this.drawClock(this.timeLeft.at(time));
    this.drawCable(this.unplugged.at(time));
  }

  private tell(): void {
    const { camera, hour, program, build, timeLeft } = this;
    const part = (id: string, first?: Partial<Pose>) => {
      const found = new Part(this.find(id), first);
      this.parts.push(found);
      return found;
    };
    const word = (id: string, first?: Partial<Pose>) => {
      const found = new Part(this.find(id), first);
      this.words.push(found);
      return found;
    };
    const hidden = { opacity: 0 };
    const above = { y: -800, opacity: 0 };
    const drop = (what: Part, start: number) =>
      what.to({ opacity: 1 }, start).to({ y: 0 }, start, 0.7, bounce);
    const flash = (what: Part, start: number) =>
      what.fade(1, start, 0.12).fade(0, start + 0.25, 0.6);

    const vendor = part("vendor");
    const vendorOutside = part("vendor-leaving", { x: -60, opacity: 0 });
    const vendorSheet = part("vendor-sheet");
    const vendorLight = part("vendor-light");
    const shutter = part("shutter");
    const closedSign = part("closed-sign");
    const yours = part("yours", { x: -1050 });
    const you = part("you");
    const machine = part("program", { opacity: 0 });
    const gear = part("program-gear-2-place");
    const looseGear = part("loose-gear", hidden);
    const smoke = [1, 2, 3, 4, 5].map((i) => part(`smoke-${i}`, { size: 0.3, opacity: 0 }));
    const yourSheet = part("your-sheet", hidden);
    const room = part("room", above);
    const roomSheet = part("room-sheet", hidden);
    const plug = part("plug", { x: 206, y: -470 });
    const spark = part("spark", { size: 0.4, opacity: 0 });
    const network = part("network");
    const buildParts = ["belt", "body", "window", "gears", "gauge", "lamp"].map((name) =>
      part(`build-${name}`, { x: -258, y: -286, size: 0.18, opacity: 0 }),
    );
    const seal = part("seal", { size: 2.6, opacity: 0 });
    const safe = part("safe", above);
    const safeSheet = part("safe-sheet", hidden);
    const safeLight = part("safe-light", hidden);
    const door = part("door", { width: 0.13 });
    const wheel = part("wheel");
    const yourGlow = part("glow-yours", hidden);
    const theirGlow = part("glow-theirs", hidden);
    const custodians = [1, 2, 3].map((i) => part(`custodian-${i}`));
    const contract = part("contract", { y: 120, opacity: 0 });
    const halo = part("contract-halo", hidden);
    const wires = part("wires", hidden);
    const shackle = part("shackle");
    const stack = [2, 3].map((i) => part(`stack-${i}`));
    const signal = part("signal", hidden);
    const ghost = part("ghost", { x: -86, y: -131, size: 0.338, opacity: 0 });
    const sheet = part("sheet", { ...AT_VENDOR, opacity: 0 });
    const yourKey = part("your-key", { ...YOUR_KEYHOLE, size: 0.45, opacity: 0 });
    const theirKey = part("their-key", { ...ABOVE_SAFE, opacity: 0 });
    const pieces = [1, 2, 3].map((i) => part(`piece-${i}`, hidden));
    const discs = [1, 2, 3].map((i) => part(`disc-${i}`, hidden));
    const checks = [1, 2, 3].map((i) =>
      part(`check-${i}`, { x: CUSTODIANS[i - 1]! + 26, y: -520, opacity: 0 }),
    );
    const coins = [1, 2].map((i) => part(`coin-${i}`, hidden));
    const names = {
      vendor: word("name-vendor"),
      you: word("name-you"),
      room: word("name-room", hidden),
      custodians: word("name-custodians", hidden),
    };
    const tags = {
      program: word("tag-program", hidden),
      source: word("tag-source", hidden),
      offline: word("tag-offline", hidden),
    };

    /** Takes the sheet from one place to another. */
    const carry = (
      [from, there]: [Partial<Pose>, Part],
      [to, here]: [Partial<Pose>, Part],
      top: number,
      start: number,
      keepsCopy = false,
    ) => {
      sheet.to({ ...from, opacity: 1 }, start).fly(to, top, start, 1);
      if (!keepsCopy) there.to({ opacity: 0 }, start);
      here.to({ opacity: 1 }, start + 1);
      sheet.to({ opacity: 0 }, start + 1.02);
    };
    /** Puts a piece where it belongs in the whole key. */
    const inKey = (i: number, { x, y }: { x: number; y: number }, size: number) => ({
      x: x + PIECES[i]! * size,
      y,
      size,
    });
    /** The vendor tells the contract that it is still there. */
    const checkIn = (start: number) => {
      vendor.hop(start);
      signal
        .to({ x: 135, y: 0, opacity: 1 }, start + 0.1)
        .to({ y: 110 }, start + 0.1, 0.45, even)
        .to({ opacity: 0 }, start + 0.55);
      flash(halo, start + 0.5);
      timeLeft.change(1, start + 0.55, 0.3);
    };

    // 1. The vendor builds the program from the source, which stays with it.
    let start: number = CHAPTERS[0];
    ghost.fade(1, start + 0.5, 0.15).fly({ x: 600, y: -56, size: 0.7 }, -300, start + 0.6, 1.1);
    ghost.fade(0, start + 1.7, 0.35);
    machine.fade(1, start + 1.65, 0.2);
    program.running.change(1, start + 2, 0.5);
    you.hop(start + 2.1);
    tags.program.pop(start + 2.4);
    vendorSheet.to({ size: 1.14 }, start + 3.5, 0.35, overshoot);
    tags.source.pop(start + 3.6);
    vendorSheet.to({ size: 1 }, start + 5, 0.4);

    // 2. A machine without a network builds the same program from the same source.
    start = CHAPTERS[1];
    tags.program.fade(0, start - 0.05, 0.2);
    tags.source.fade(0, start + 0.1);
    yours.to({ x: 0 }, start, 0.95);
    camera.look({ wide: [-290, 960, -520, 85], tall: [-250, 900, -480, 85] }, start);
    drop(room, start + 0.55);
    names.room.pop(start + 1.2);
    carry([AT_VENDOR, vendorSheet], [IN_ROOM, roomSheet], -430, start + 1.5, true);
    camera.look({ tall: [355, 1000, -480, 85] }, start + 2);
    plug
      .to({ x: 188 }, start + 2.9, 0.12, speedUp)
      .to({ x: 150, y: -440, turn: -68 }, start + 3.02, 0.4, overshoot);
    this.unplugged.change(1, start + 2.98, 0.35);
    spark
      .fade(1, start + 2.96, 0.04)
      .to({ size: 1.5 }, start + 2.96, 0.35, slowDown)
      .fade(0, start + 3.16, 0.2);
    network.fade(0.3, start + 3.1, 0.4);
    tags.offline.pop(start + 3.2);
    buildParts.forEach((piece, i) => {
      const at = start + 3.7 + 0.22 * i;
      piece.fade(1, at, 0.08).to({ x: 0 }, at, 0.42).to({ y: 0, size: 1 }, at, 0.46, overshoot);
    });
    build.running.change(1, start + 5.3, 0.4);
    seal.fade(1, start + 5.8, 0.1).to({ size: 1 }, start + 5.8, 0.26, speedUp);

    // 3. The source goes into a safe with two keys.
    start = CHAPTERS[2];
    tags.offline.fade(0, start - 0.05, 0.2);
    camera.look({ wide: [420, 1700, -600, 85], tall: [330, 1420, -480, 85] }, start);
    drop(safe, start + 0.3);
    carry([IN_ROOM, roomSheet], [IN_SAFE, safeSheet], -450, start + 1.2);
    build.running.change(0, start + 1.2, 0.3);
    for (const piece of buildParts) piece.fade(0, start + 1.4);
    camera.look({ tall: [840, 1440, -600, 85] }, start + 1.6);
    door.to({ width: 1 }, start + 2.5, 0.4, speedUp);
    wheel.to({ turn: 360 }, start + 2.9, 0.9, slowDown);
    flash(yourGlow, start + 3.4);
    yourKey
      .fade(1, start + 3.5, 0.1)
      .fly({ x: 1335, y: -192, size: 0.7, turn: -90 }, -330, start + 3.5, 0.9);
    you.hop(start + 4.3);
    flash(theirGlow, start + 4.6);
    pieces.forEach((piece, i) => {
      piece
        .to(inKey(i, THEIR_KEYHOLE, 0.45), start + 4.7)
        .fade(1, start + 4.7, 0.1)
        .to(inKey(i, ABOVE_SAFE, 1), start + 4.7, 0.6)
        .to({ x: CUSTODIANS[i], y: -490, size: 0.72 }, start + 5.5, 0.5, overshoot);
      discs[i]!.fade(1, start + 5.5, 0.2);
      custodians[i]!.hop(start + 5.9 + 0.08 * i, 22);
    });
    names.custodians.pop(start + 6);

    // 4. The contract pays the vendor, and waits for its check-ins.
    start = CHAPTERS[3];
    camera.look({ wide: [-290, 1990, -560, 305], tall: [-250, 620, -430, 305] }, start);
    wires.fade(1, start + 0.6, 0.5);
    contract.fade(1, start + 0.6, 0.2).to({ y: 0 }, start + 0.6, 0.55, overshoot);
    checks.forEach((check, i) => check.pop(start + 1.3 + 0.15 * i).fade(0, start + 3));
    flash(halo, start + 1.9);
    timeLeft.change(0.3, start + 1.2, 3.2, even);
    coins.forEach((coin, i) => {
      const at = start + 2.1 + 0.2 * i;
      stack[1 - i]!.to({ y: -30 }, at, 0.25).fade(0, at, 0.25);
      coin
        .to({ x: 135, y: 190, opacity: 1 }, at + 0.1)
        .to({ y: -70 }, at + 0.1, 0.8)
        .fade(0, at + 0.9, 0.12);
    });
    vendor.hop(start + 3.1);
    checkIn(start + 4.6);
    timeLeft.change(0.55, start + 5.7, 0.9, even);
    checkIn(start + 6.6);

    // 5. The vendor goes bankrupt, and then the program breaks.
    start = CHAPTERS[4];
    camera.look({ wide: [-480, 640, -480, 85], tall: [-330, 330, -430, 85] }, start, 0.9);
    for (const under of [contract, wires]) under.fade(0, start);
    for (const item of [...discs, ...pieces]) item.fade(0, start);
    timeLeft.change(0.5, start, 6, even);
    vendor.to({ x: -260 }, start + 0.8, 0.6, speedUp);
    vendorOutside.to({ opacity: 1 }, start + 1.3).to({ x: -410 }, start + 1.3, 2.1, even);
    for (let i = 0; i < 6; i++) vendorOutside.hop(start + 1.3 + 0.35 * i, 12);
    [0.1, 0.75, 0.1, 0.6, 0].forEach((light, i) =>
      vendorLight.fade(light, start + 1.3 + 0.09 * i, 0.03),
    );
    shutter.to({ y: 264 }, start + 1.9, 0.6, bounce);
    [9, -6, 4, -2, 0].forEach((turn, i) => closedSign.to({ turn }, start + 2.1 + 0.25 * i, 0.25));
    hour.change(1, start + 1.3, 2);
    camera.look({ wide: [1000, 2010, -560, 85], tall: [1280, 2000, -430, 85] }, start + 3.7);
    names.custodians.fade(0, start + 3.7);
    const failure = start + 4.8;
    program.broken.change(1, failure, 0.12);
    program.running.change(0, failure, 0.35);
    gear.to({ opacity: 0 }, failure);
    looseGear
      .to({ opacity: 1 }, failure)
      .to({ x: 150 }, failure, 0.95, slowDown)
      .to({ turn: 560 }, failure, 1.3, slowDown)
      .to({ y: -90 }, failure, 0.3, slowDown)
      .to({ y: 137 }, failure + 0.3, 0.75, bounce);
    smoke.forEach((puff, i) => {
      const at = failure + 0.05 + 0.16 * i;
      puff
        .fade(0.75, at, 0.12)
        .to({ x: 16 * (i - 2), y: -65 - 9 * i, size: 1.1 }, at, 1.3, slowDown)
        .fade(0, at + 0.7, 0.6);
    });
    you.hop(failure + 0.1, 46);

    // 6. The time runs out. The contract opens the release, and two keys open the safe.
    start = CHAPTERS[5];
    camera.look({ wide: [-290, 1990, -560, 305], tall: [-250, 620, -430, 305] }, start);
    for (const under of [contract, wires]) under.fade(1, start + 0.4);
    timeLeft.change(0, start + 0.7, 1.2, speedUp);
    flash(halo, start + 2);
    shackle.to({ y: -16 }, start + 2, 0.2, overshoot);
    signal
      .to({ x: 564, y: 192, opacity: 1 }, start + 2.2)
      .to({ x: 1075 }, start + 2.2, 0.6, even)
      .to({ y: 0 }, start + 2.8, 0.25, even)
      .to({ opacity: 0 }, start + 3.05);
    camera.look({ tall: [500, 1300, -560, 305] }, start + 2.2, 0.75);
    for (const under of [contract, wires]) under.fade(0, start + 3.05);
    // From here on the safe is what matters.
    start += 3.05;
    camera.look({ wide: [880, 2010, -600, 85], tall: [840, 1440, -600, 85] }, start);
    names.custodians.fade(1, start + 0.4);
    for (const item of [...discs, ...pieces]) item.fade(1, start + 0.1);
    custodians[0]!.fade(0.4, start + 0.95);
    pieces[0]!.fade(0.3, start + 0.95);
    for (const i of [1, 2]) {
      custodians[i]!.hop(start + 0.95 + 0.1 * i);
      discs[i]!.fade(0, start + 1.25, 0.2);
      pieces[i]!.to(inKey(i, ABOVE_SAFE, 1), start + 1.25, 0.5).to({ opacity: 0 }, start + 1.77);
    }
    theirKey
      .to({ opacity: 1 }, start + 1.75)
      .to({ ...THEIR_KEYHOLE, size: 0.6 }, start + 2.05, 0.55)
      .to({ width: 0.34 }, start + 2.4, 0.25, speedUp);
    theirGlow.fade(1, start + 2.6, 0.15);
    you.hop(start + 2.45);
    yourKey
      .fly({ ...YOUR_KEYHOLE, size: 0.6, turn: 0 }, -330, start + 2.55, 0.75)
      .to({ width: 0.34 }, start + 3.05, 0.25, speedUp);
    yourGlow.fade(1, start + 3.3, 0.15);
    for (const key of [yourKey, theirKey]) {
      key.to({ turn: 90 }, start + 3.45, 0.3).fade(0, start + 3.95, 0.2);
    }
    wheel.to({ turn: -60 }, start + 3.75, 0.6);
    door.to({ width: 0.13 }, start + 4.05, 0.7);
    for (const glow of [yourGlow, theirGlow]) glow.fade(0, start + 4.15);
    safeLight.fade(1, start + 4.15, 0.5).fade(0.3, start + 6.15, 0.6);
    hour.change(0, start + 4.15, 2.4);
    carry([IN_SAFE, safeSheet], [AT_YOURS, yourSheet], -450, start + 4.85);
    names.custodians.fade(0, start + 4.85);
    camera.look({ tall: [1270, 2000, -430, 85] }, start + 4.95);
    looseGear
      .fly({ x: 0, y: 0, turn: 720 }, -60, start + 5.95, 0.5)
      .to({ opacity: 0 }, start + 6.45);
    gear.to({ opacity: 1 }, start + 6.45);
    program.broken.change(0, start + 6.5, 0.2);
    program.running.change(1, start + 6.5, 0.5);
    machine.to({ size: 1.06 }, start + 6.5, 0.12).to({ size: 1 }, start + 6.62, 0.5, overshoot);
    you.hop(start + 6.55, 46);
    camera.look({ wide: [-540, 2050, -560, 85] }, start + 6.95);
  }

  private drawClock(left: number): void {
    const radius = 50;
    const angle = 2 * Math.PI * Math.min(left, 0.9999);
    const x = radius * Math.sin(angle);
    const y = -radius * Math.cos(angle);
    const arc = this.find("clock-arc");
    arc.setAttribute(
      "d",
      `M0 0V${-radius}A${radius} ${radius} 0 ${left > 0.5 ? 1 : 0} 1 ${x.toFixed(2)} ${y.toFixed(2)}Z`,
    );
    this.find("clock-hand").setAttribute("transform", `rotate(${(360 * left).toFixed(1)})`);
    const colour = mix("#d79a16", "#c8322a", Math.min(1, Math.max(0, 1.5 - 5 * left)));
    arc.setAttribute("fill", colour);
    this.find("clock-ring").setAttribute("stroke", left < 0.3 ? colour : "#3f5163");
  }

  /** The cable swings away from the network. */
  private drawCable(away: number): void {
    const between = (from: number, to: number) => (from + (to - from) * away).toFixed(1);
    this.find("cable").setAttribute(
      "d",
      `M150 -388V${between(-452, -420)}Q150 ${between(-470, -424)} ${between(168, 152)} ` +
        `${between(-470, -430)}H${between(206, 152)}`,
    );
  }

  private find(id: string): SVGElement {
    const element = this.town.querySelector<SVGElement>(`#${id}`);
    if (!element) throw new Error(`The town has no ${id}`);
    return element;
  }
}
