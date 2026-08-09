import "./style.css";

type Screen = "title" | "howto" | "countdown" | "playing" | "paused" | "matchover";
type Mode = "solo" | "versus";
type Side = "left" | "right";
type MenuAction = "solo" | "versus" | "howto" | "resume" | "restart" | "menu" | "playAgain";

const FIELD_W = 1280;
const FIELD_H = 720;
const FIELD_CENTER_X = FIELD_W / 2;
const FIELD_CENTER_Y = FIELD_H / 2;
const DT = 1 / 120;
const COUNTDOWN_SECONDS = 1;
const PADDLE_W = 16;
const PADDLE_H = 110;
const PADDLE_HALF_H = PADDLE_H / 2;
const PADDLE_SPEED = 720;
const AI_MAX_SPEED = 560;
const BALL_RADIUS = 11;
const SERVE_SPEED = 520;
const BALL_SPEED_CAP = 980;
const OBSTACLE_W = 20;
const OBSTACLE_H = 140;
const TRAIL_SECONDS = 0.12;
const TRAIL_MAX_POINTS = Math.ceil(TRAIL_SECONDS / DT) + 4;
const TWO_PI = Math.PI * 2;

const COLORS = {
  bg: "#0b0e14",
  p1: "#3ae7c4",
  p2: "#ff5c8a",
  ball: "#f2f5f7",
  obstacle: "#ffb454",
  net: "#243044",
  text: "#e6edf3",
  subtext: "#8a94a6",
};

const MENU_ITEMS: Record<Screen, { label: string; action: MenuAction }[]> = {
  title: [
    { label: "SOLO", action: "solo" },
    { label: "VERSUS", action: "versus" },
    { label: "HOW TO PLAY", action: "howto" },
  ],
  paused: [
    { label: "RESUME", action: "resume" },
    { label: "RESTART", action: "restart" },
    { label: "QUIT TO MENU", action: "menu" },
  ],
  matchover: [
    { label: "PLAY AGAIN", action: "playAgain" },
    { label: "MENU", action: "menu" },
  ],
  howto: [],
  countdown: [],
  playing: [],
};

const obstacles = [
  { cx: 490, cy: 220, hw: 10, hh: 70 },
  { cx: 790, cy: 500, hw: 10, hh: 70 },
];

interface PaddleState {
  cy: number;
  vy: number;
}

interface TrailPoint {
  x: number;
  y: number;
}

interface BallState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  spin: number;
  held: boolean;
  countdown: number;
  serveTarget: Side;
  trail: TrailPoint[];
}

interface InputState {
  held: Set<string>;
}

interface CoreState {
  screen: Screen;
  mode: Mode;
  score: { p1: number; p2: number };
  winner: Side | null;
  muted: boolean;
  paddles: Record<Side, PaddleState>;
  ball: BallState;
  simTime: number;
  menuIndex: number;
  titleBackdropPhase: number;
}

interface Snapshot {
  version: 1;
  screen: Screen;
  mode: Mode;
  score: { p1: number; p2: number };
  winner: Side | null;
  muted: boolean;
  paddles: Record<Side, PaddleState>;
  ball: {
    x: number;
    y: number;
    vx: number;
    vy: number;
    speed: number;
    spin: number;
    held: boolean;
  };
  simTime: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function approach(current: number, target: number, maxDelta: number): number {
  if (current < target) return Math.min(current + maxDelta, target);
  return Math.max(current - maxDelta, target);
}

function speedOf(ball: BallState): number {
  return Math.hypot(ball.vx, ball.vy);
}

function createRng(seed = 0x12345678): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let x = Math.imul(t ^ (t >>> 15), 1 | t);
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

function createInitialState(): CoreState {
  return {
    screen: "title",
    mode: "solo",
    score: { p1: 0, p2: 0 },
    winner: null,
    muted: false,
    paddles: {
      left: { cy: FIELD_CENTER_Y, vy: 0 },
      right: { cy: FIELD_CENTER_Y, vy: 0 },
    },
    ball: {
      x: FIELD_CENTER_X,
      y: FIELD_CENTER_Y,
      vx: 0,
      vy: 0,
      spin: 0,
      held: true,
      countdown: COUNTDOWN_SECONDS,
      serveTarget: "left",
      trail: [{ x: FIELD_CENTER_X, y: FIELD_CENTER_Y }],
    },
    simTime: 0,
    menuIndex: 0,
    titleBackdropPhase: 0,
  };
}

class AudioBank {
  ctx: AudioContext | null = null;
  enabled = false;

  ensure(): void {
    if (this.ctx) return;
    try {
      this.ctx = new AudioContext();
      this.enabled = true;
    } catch {
      this.enabled = false;
    }
  }

  async unlock(): Promise<void> {
    this.ensure();
    if (!this.ctx) return;
    if (this.ctx.state !== "running") {
      try {
        await this.ctx.resume();
      } catch {
        this.enabled = false;
      }
    }
  }

  tone(freq: number, duration: number, type: OscillatorType, volume: number): void {
    if (!this.ctx || this.ctx.state !== "running") return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.92, now + duration);
    gain.gain.setValueAtTime(volume, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain).connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + duration);
  }

  paddle(): void {
    this.tone(520, 0.07, "square", 0.028);
  }

  bounce(): void {
    this.tone(280, 0.05, "triangle", 0.02);
  }

  score(): void {
    this.tone(180, 0.18, "sawtooth", 0.035);
  }
}

class CaromGame {
  state = createInitialState();
  rng = createRng();
  input: InputState = { held: new Set() };
  autoStep = true;
  debugOverlay = false;
  driverControl = false;
  aiControl = false;
  lastServeReceiver: Side = "left";
  audio = new AudioBank();
  lastFrame = performance.now();
  accumulator = 0;
  countdownFlash = 0;
  pendingSfx: ("paddle" | "bounce" | "score")[] = [];

  constructor(private readonly onChange: () => void) {}

  reset(seed?: number): void {
    this.state = createInitialState();
    this.rng = createRng(seed ?? 0x12345678);
    this.input.held.clear();
    this.autoStep = false;
    this.driverControl = false;
    this.aiControl = false;
    this.lastServeReceiver = "left";
    this.pendingSfx.length = 0;
    this.onChange();
  }

  setAutoStep(enabled: boolean): void {
    this.autoStep = Boolean(enabled);
  }

  snapshot(): Snapshot {
    const { screen, mode, score, winner, muted, paddles, ball, simTime } = this.state;
    return {
      version: 1,
      screen,
      mode,
      score: { ...score },
      winner,
      muted,
      paddles: {
        left: { ...paddles.left },
        right: { ...paddles.right },
      },
      ball: {
        x: ball.x,
        y: ball.y,
        vx: ball.vx,
        vy: ball.vy,
        speed: speedOf(ball),
        spin: ball.spin,
        held: ball.held,
      },
      simTime,
    };
  }

  startMatch(mode: Mode, driverControl = true): void {
    this.driverControl = driverControl;
    this.aiControl = false;
    this.state.mode = mode;
    this.state.score = { p1: 0, p2: 0 };
    this.state.winner = null;
    this.state.paddles.left = { cy: FIELD_CENTER_Y, vy: 0 };
    this.state.paddles.right = { cy: FIELD_CENTER_Y, vy: 0 };
    this.lastServeReceiver = "left";
    this.beginCountdown();
  }

  beginCountdown(): void {
    const ball = this.state.ball;
    this.state.screen = "countdown";
    ball.x = FIELD_CENTER_X;
    ball.y = FIELD_CENTER_Y;
    ball.vx = 0;
    ball.vy = 0;
    ball.spin = 0;
    ball.held = true;
    ball.countdown = COUNTDOWN_SECONDS;
    ball.serveTarget = this.lastServeReceiver;
    ball.trail = [{ x: ball.x, y: ball.y }];
  }

  serveNow(): void {
    this.driverControl = true;
    if (this.state.screen === "playing") {
      this.state.ball.x = FIELD_CENTER_X;
      this.state.ball.y = FIELD_CENTER_Y;
      this.state.ball.spin = 0;
    }
    this.launchServe();
  }

  private launchServe(): void {
    const ball = this.state.ball;
    const sign = ball.serveTarget === "left" ? -1 : 1;
    const angle = (this.rng() * 60 - 30) * (Math.PI / 180);
    ball.vx = Math.cos(angle) * SERVE_SPEED * sign;
    ball.vy = Math.sin(angle) * SERVE_SPEED;
    ball.spin = 0;
    ball.held = false;
    ball.countdown = 0;
    ball.trail = [{ x: ball.x, y: ball.y }];
    this.state.screen = "playing";
  }

  setScore(p1: number, p2: number): void {
    this.driverControl = true;
    this.state.score.p1 = Math.max(0, Math.floor(p1));
    this.state.score.p2 = Math.max(0, Math.floor(p2));
    this.state.winner = null;
  }

  setPaddle(side: Side, state: Partial<PaddleState>): void {
    this.driverControl = true;
    this.aiControl = false;
    const paddle = this.state.paddles[side];
    if (typeof state.cy === "number") paddle.cy = clamp(state.cy, PADDLE_HALF_H, FIELD_H - PADDLE_HALF_H);
    if (typeof state.vy === "number") paddle.vy = clamp(state.vy, -PADDLE_SPEED, PADDLE_SPEED);
  }

  setBall(index: number, state: Partial<Pick<BallState, "x" | "y" | "vx" | "vy" | "spin">>): void {
    if (index !== 0) throw new Error("Carom has exactly one ball at index 0.");
    this.driverControl = true;
    this.aiControl = false;
    const ball = this.state.ball;
    if (typeof state.x === "number") ball.x = state.x;
    if (typeof state.y === "number") ball.y = state.y;
    if (typeof state.vx === "number") ball.vx = state.vx;
    if (typeof state.vy === "number") ball.vy = state.vy;
    if (typeof state.spin === "number") ball.spin = clamp(state.spin, -900, 900);
    ball.held = false;
    ball.countdown = 0;
    ball.trail = [{ x: ball.x, y: ball.y }];
    if (this.state.screen === "countdown") this.state.screen = "playing";
  }

  setAiControl(enabled: boolean): void {
    this.aiControl = this.state.mode === "solo" && enabled;
  }

  keyDown(code: string): void {
    this.handleInput(code, true);
  }

  keyUp(code: string): void {
    this.handleInput(code, false);
  }

  press(code: string): void {
    this.keyDown(code);
    this.keyUp(code);
  }

  private handleInput(code: string, down: boolean): void {
    if (down) {
      this.input.held.add(code);
      void this.audio.unlock();
    } else {
      this.input.held.delete(code);
    }

    if (!down) return;

    if (code === "Backquote") {
      this.debugOverlay = !this.debugOverlay;
      return;
    }
    if (code === "KeyM") {
      this.state.muted = !this.state.muted;
      return;
    }

    if (this.state.screen === "playing" || this.state.screen === "countdown") {
      if (code === "Escape" || code === "KeyP") {
        this.state.screen = "paused";
        this.state.menuIndex = 0;
      }
      return;
    }

    if (this.state.screen === "paused") {
      if (code === "Escape") {
        this.state.screen = this.state.ball.held ? "countdown" : "playing";
        return;
      }
      this.handleMenuKey(code, MENU_ITEMS.paused);
      return;
    }

    if (this.state.screen === "title") {
      this.handleMenuKey(code, MENU_ITEMS.title);
      return;
    }

    if (this.state.screen === "matchover") {
      if (code === "Escape") {
        this.toTitle();
        return;
      }
      this.handleMenuKey(code, MENU_ITEMS.matchover);
      return;
    }

    if (this.state.screen === "howto" && (code === "Escape" || code === "Enter" || code === "Space")) {
      this.state.screen = "title";
      this.state.menuIndex = 0;
    }
  }

  private handleMenuKey(code: string, items: { label: string; action: MenuAction }[]): void {
    if (code === "ArrowUp" || code === "KeyW") {
      this.state.menuIndex = (this.state.menuIndex + items.length - 1) % items.length;
    } else if (code === "ArrowDown" || code === "KeyS") {
      this.state.menuIndex = (this.state.menuIndex + 1) % items.length;
    } else if (code === "Enter" || code === "Space") {
      this.activate(items[this.state.menuIndex]?.action);
    } else if (code === "Escape") {
      this.toTitle();
    }
  }

  private activate(action?: MenuAction): void {
    switch (action) {
      case "solo":
        this.startMatch("solo", false);
        break;
      case "versus":
        this.startMatch("versus", false);
        break;
      case "howto":
        this.state.screen = "howto";
        break;
      case "resume":
        this.state.screen = this.state.ball.held ? "countdown" : "playing";
        break;
      case "restart":
        this.driverControl = false;
        this.aiControl = false;
        this.state.score = { p1: 0, p2: 0 };
        this.state.winner = null;
        this.lastServeReceiver = "left";
        this.state.paddles.left = { cy: FIELD_CENTER_Y, vy: 0 };
        this.state.paddles.right = { cy: FIELD_CENTER_Y, vy: 0 };
        this.beginCountdown();
        break;
      case "menu":
        this.toTitle();
        break;
      case "playAgain":
        this.driverControl = false;
        this.aiControl = false;
        this.state.score = { p1: 0, p2: 0 };
        this.state.winner = null;
        this.lastServeReceiver = "left";
        this.beginCountdown();
        break;
      default:
        break;
    }
  }

  private toTitle(): void {
    const muted = this.state.muted;
    this.state = createInitialState();
    this.state.muted = muted;
    this.driverControl = false;
    this.aiControl = false;
  }

  frame(now: number): void {
    const elapsed = Math.min(0.05, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    if (this.autoStep && (this.state.screen === "countdown" || this.state.screen === "playing")) {
      this.accumulator += elapsed;
      while (this.accumulator >= DT) {
        this.tick();
        this.accumulator -= DT;
      }
    } else {
      this.accumulator = 0;
    }
    this.state.titleBackdropPhase += elapsed * 0.4;
    this.countdownFlash += elapsed * 3.4;
    this.flushSfx();
  }

  step(ticks: number): void {
    if (!Number.isInteger(ticks) || ticks < 0) throw new Error("step(ticks) requires a non-negative integer.");
    this.autoStep = false;
    if (this.state.screen !== "countdown" && this.state.screen !== "playing") return;
    for (let i = 0; i < ticks; i += 1) this.tick();
    this.flushSfx();
  }

  private tick(): void {
    this.state.simTime += DT;
    this.updatePaddles();
    if (this.state.screen === "countdown") {
      const ball = this.state.ball;
      ball.countdown = Math.max(0, ball.countdown - DT);
      ball.trail = [{ x: ball.x, y: ball.y }];
      if (ball.countdown <= 0) this.launchServe();
      return;
    }
    if (this.state.screen !== "playing") return;
    this.stepBall();
  }

  private updatePaddles(): void {
    const leftTargetVy = this.driverControl
      ? this.state.paddles.left.vy
      : this.movementVelocity(["KeyW", "ArrowUp"], ["KeyS", "ArrowDown"]);
    this.state.paddles.left.vy = clamp(leftTargetVy, -PADDLE_SPEED, PADDLE_SPEED);

    if (this.state.mode === "solo" && !this.driverControl) {
      this.updateAi();
    } else if (this.state.mode === "solo" && this.aiControl) {
      this.updateAi();
    } else if (this.driverControl) {
      this.state.paddles.right.vy = clamp(this.state.paddles.right.vy, -PADDLE_SPEED, PADDLE_SPEED);
    } else {
      this.state.paddles.right.vy = this.movementVelocity(["ArrowUp"], ["ArrowDown"]);
    }

    this.state.paddles.left.cy = clamp(this.state.paddles.left.cy + this.state.paddles.left.vy * DT, PADDLE_HALF_H, FIELD_H - PADDLE_HALF_H);
    this.state.paddles.right.cy = clamp(this.state.paddles.right.cy + this.state.paddles.right.vy * DT, PADDLE_HALF_H, FIELD_H - PADDLE_HALF_H);
  }

  private movementVelocity(upCodes: string[], downCodes: string[]): number {
    const up = upCodes.some((code) => this.input.held.has(code));
    const down = downCodes.some((code) => this.input.held.has(code));
    if (up === down) return 0;
    return up ? -PADDLE_SPEED : PADDLE_SPEED;
  }

  private updateAi(): void {
    const paddle = this.state.paddles.right;
    const ball = this.state.ball;
    let target = FIELD_CENTER_Y;
    if (!ball.held && ball.vx > 0) {
      target = clamp(ball.y + ball.vy * 0.12, PADDLE_HALF_H, FIELD_H - PADDLE_HALF_H);
    }
    const delta = target - paddle.cy;
    if (Math.abs(delta) <= 10) {
      paddle.vy = 0;
      return;
    }
    const desired = clamp(delta / DT, -AI_MAX_SPEED, AI_MAX_SPEED);
    paddle.vy = approach(paddle.vy, desired, AI_MAX_SPEED * 0.18);
  }

  private stepBall(): void {
    const ball = this.state.ball;
    const speed = speedOf(ball);
    if (speed > 0.0001 && ball.spin !== 0) {
      const ux = ball.vx / speed;
      const uy = ball.vy / speed;
      ball.vx += -uy * ball.spin * DT;
      ball.vy += ux * ball.spin * DT;
    }
    ball.spin *= Math.pow(0.5, DT / 0.8);
    ball.x += ball.vx * DT;
    ball.y += ball.vy * DT;

    let bounced = false;
    if (ball.y - BALL_RADIUS < 0) {
      ball.y = BALL_RADIUS;
      ball.vy = Math.abs(ball.vy);
      bounced = true;
    } else if (ball.y + BALL_RADIUS > FIELD_H) {
      ball.y = FIELD_H - BALL_RADIUS;
      ball.vy = -Math.abs(ball.vy);
      bounced = true;
    }

    const paddleHit = this.resolvePaddleCollision("left") || this.resolvePaddleCollision("right");
    bounced = bounced || this.resolveObstacleCollisions();

    if (paddleHit) {
      this.pendingSfx.push("paddle");
    } else if (bounced) {
      this.pendingSfx.push("bounce");
    }

    if (ball.x < 0) {
      this.scorePoint("right");
    } else if (ball.x > FIELD_W) {
      this.scorePoint("left");
    }

    ball.trail.push({ x: ball.x, y: ball.y });
    while (ball.trail.length > TRAIL_MAX_POINTS) ball.trail.shift();
  }

  private resolvePaddleCollision(side: Side): boolean {
    const ball = this.state.ball;
    const paddle = this.state.paddles[side];
    const left = side === "left" ? 48 : 1216;
    const right = left + PADDLE_W;
    const top = paddle.cy - PADDLE_HALF_H;
    const bottom = paddle.cy + PADDLE_HALF_H;
    const closestX = clamp(ball.x, left, right);
    const closestY = clamp(ball.y, top, bottom);
    const dx = ball.x - closestX;
    const dy = ball.y - closestY;
    if (dx * dx + dy * dy > BALL_RADIUS * BALL_RADIUS) return false;

    if ((side === "left" && ball.vx >= 0) || (side === "right" && ball.vx <= 0)) return false;

    const offset = clamp((ball.y - paddle.cy) / PADDLE_HALF_H, -1, 1);
    const theta = offset * (55 * Math.PI / 180);
    const nextSpeed = Math.min(Math.max(speedOf(ball), SERVE_SPEED) * 1.04, BALL_SPEED_CAP);
    const dir = side === "left" ? 1 : -1;
    ball.vx = Math.cos(theta) * nextSpeed * dir;
    ball.vy = Math.sin(theta) * nextSpeed;
    ball.spin = clamp(ball.spin + paddle.vy * 0.85, -900, 900);
    ball.x = side === "left" ? right + BALL_RADIUS : left - BALL_RADIUS;
    return true;
  }

  private resolveObstacleCollisions(): boolean {
    const ball = this.state.ball;
    let bounced = false;
    for (const obstacle of obstacles) {
      const left = obstacle.cx - obstacle.hw;
      const right = obstacle.cx + obstacle.hw;
      const top = obstacle.cy - obstacle.hh;
      const bottom = obstacle.cy + obstacle.hh;
      const closestX = clamp(ball.x, left, right);
      const closestY = clamp(ball.y, top, bottom);
      const dx = ball.x - closestX;
      const dy = ball.y - closestY;
      if (dx * dx + dy * dy > BALL_RADIUS * BALL_RADIUS) continue;

      const overlapX = BALL_RADIUS - Math.abs(dx);
      const overlapY = BALL_RADIUS - Math.abs(dy);
      if (overlapX < overlapY) {
        if (ball.x < obstacle.cx) {
          ball.x = left - BALL_RADIUS;
          ball.vx = -Math.abs(ball.vx);
        } else {
          ball.x = right + BALL_RADIUS;
          ball.vx = Math.abs(ball.vx);
        }
      } else {
        if (ball.y < obstacle.cy) {
          ball.y = top - BALL_RADIUS;
          ball.vy = -Math.abs(ball.vy);
        } else {
          ball.y = bottom + BALL_RADIUS;
          ball.vy = Math.abs(ball.vy);
        }
      }
      bounced = true;
    }
    return bounced;
  }

  private scorePoint(winner: Side): void {
    if (winner === "left") this.state.score.p1 += 1;
    else this.state.score.p2 += 1;
    this.pendingSfx.push("score");
    const leader = Math.max(this.state.score.p1, this.state.score.p2);
    const trailing = Math.min(this.state.score.p1, this.state.score.p2);
    if (leader >= 11 && leader - trailing >= 2) {
      this.state.winner = winner;
      this.state.screen = "matchover";
      this.state.menuIndex = 0;
      return;
    }
    this.lastServeReceiver = winner === "left" ? "right" : "left";
    this.beginCountdown();
  }

  private flushSfx(): void {
    if (this.state.muted) {
      this.pendingSfx.length = 0;
      return;
    }
    for (const kind of this.pendingSfx) {
      if (kind === "paddle") this.audio.paddle();
      else if (kind === "bounce") this.audio.bounce();
      else this.audio.score();
    }
    this.pendingSfx.length = 0;
  }
}

class Renderer {
  private ctx: CanvasRenderingContext2D;

  constructor(private readonly canvas: HTMLCanvasElement, private readonly game: CaromGame) {
    const ctx = this.canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D context unavailable.");
    this.ctx = ctx;
  }

  resize(): void {
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.floor(window.innerWidth * dpr);
    this.canvas.height = Math.floor(window.innerHeight * dpr);
  }

  render(): void {
    const { ctx } = this;
    const dpr = window.devicePixelRatio || 1;
    const width = this.canvas.width / dpr;
    const height = this.canvas.height / dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

    const scale = Math.min(width / FIELD_W, height / FIELD_H);
    const offsetX = (width - FIELD_W * scale) / 2;
    const offsetY = (height - FIELD_H * scale) / 2;
    ctx.setTransform(scale * dpr, 0, 0, scale * dpr, offsetX * dpr, offsetY * dpr);

    this.drawBackdrop();
    this.drawField();
    if (this.game.state.screen !== "title" && this.game.state.screen !== "howto") {
      this.drawHud();
    }
    this.drawScreenOverlay();
    if (this.game.debugOverlay) this.drawDebugOverlay();
  }

  private drawBackdrop(): void {
    const { ctx } = this;
    const phase = this.game.state.titleBackdropPhase;
    const glowA = ctx.createRadialGradient(220, 120, 20, 220, 120, 260);
    glowA.addColorStop(0, "rgba(58,231,196,0.18)");
    glowA.addColorStop(1, "rgba(58,231,196,0)");
    ctx.fillStyle = glowA;
    ctx.fillRect(0, 0, FIELD_W, FIELD_H);

    const glowB = ctx.createRadialGradient(1040, 600, 40, 1040, 600, 280);
    glowB.addColorStop(0, "rgba(255,92,138,0.18)");
    glowB.addColorStop(1, "rgba(255,92,138,0)");
    ctx.fillStyle = glowB;
    ctx.fillRect(0, 0, FIELD_W, FIELD_H);

    ctx.strokeStyle = "rgba(36,48,68,0.4)";
    ctx.lineWidth = 1;
    for (let i = -FIELD_H; i < FIELD_W; i += 42) {
      ctx.beginPath();
      ctx.moveTo(i + Math.sin(phase) * 18, 0);
      ctx.lineTo(i + 180 + Math.sin(phase + i * 0.005) * 18, FIELD_H);
      ctx.stroke();
    }
  }

  private drawField(): void {
    const { ctx } = this;
    ctx.save();
    ctx.strokeStyle = COLORS.net;
    ctx.lineWidth = 4;
    ctx.setLineDash([14, 18]);
    ctx.beginPath();
    ctx.moveTo(FIELD_CENTER_X, 36);
    ctx.lineTo(FIELD_CENTER_X, FIELD_H - 36);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    for (const obstacle of obstacles) this.drawRoundedBar(obstacle.cx - 10, obstacle.cy - 70, OBSTACLE_W, OBSTACLE_H, 10, COLORS.obstacle, 16);

    this.drawPaddle("left");
    this.drawPaddle("right");
    this.drawBall();
  }

  private drawRoundedBar(x: number, y: number, w: number, h: number, radius: number, color: string, blur: number): void {
    const { ctx } = this;
    ctx.save();
    ctx.shadowBlur = blur;
    ctx.shadowColor = color;
    ctx.fillStyle = color;
    roundedRectPath(ctx, x, y, w, h, radius);
    ctx.fill();
    ctx.restore();
  }

  private drawPaddle(side: Side): void {
    const paddle = this.game.state.paddles[side];
    const x = side === "left" ? 48 : 1216;
    const y = paddle.cy - PADDLE_HALF_H;
    this.drawRoundedBar(x, y, PADDLE_W, PADDLE_H, 8, side === "left" ? COLORS.p1 : COLORS.p2, 14);
  }

  private drawBall(): void {
    const { ctx } = this;
    const ball = this.game.state.ball;
    const trail = ball.trail;
    if (trail.length > 1) {
      ctx.save();
      for (let i = 1; i < trail.length; i += 1) {
        const a = trail[i - 1];
        const b = trail[i];
        const t = i / (trail.length - 1);
        ctx.strokeStyle = `rgba(242,245,247,${0.02 + 0.26 * t})`;
        ctx.lineWidth = 1 + 8 * t * t;
        ctx.lineCap = "round";
        ctx.shadowBlur = 10;
        ctx.shadowColor = COLORS.ball;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      ctx.restore();
    }

    ctx.save();
    ctx.fillStyle = COLORS.ball;
    ctx.shadowBlur = 18;
    ctx.shadowColor = COLORS.ball;
    ctx.beginPath();
    ctx.arc(ball.x, ball.y, BALL_RADIUS, 0, TWO_PI);
    ctx.fill();
    ctx.restore();
  }

  private drawHud(): void {
    const { ctx } = this;
    ctx.fillStyle = COLORS.text;
    ctx.font = "76px monospace";
    ctx.textAlign = "center";
    ctx.fillText(String(this.game.state.score.p1), 520, 116);
    ctx.fillText(String(this.game.state.score.p2), 760, 116);

    ctx.fillStyle = COLORS.subtext;
    ctx.font = "18px monospace";
    ctx.textAlign = "left";
    ctx.fillText(this.game.state.mode.toUpperCase(), 28, 34);

    if (this.game.state.muted) {
      ctx.textAlign = "right";
      ctx.fillText("MUTED", FIELD_W - 28, 34);
    }
  }

  private drawScreenOverlay(): void {
    switch (this.game.state.screen) {
      case "title":
        this.drawTitle();
        break;
      case "howto":
        this.drawHowTo();
        break;
      case "countdown":
        this.drawCountdown();
        break;
      case "paused":
        this.drawPaused();
        break;
      case "matchover":
        this.drawMatchOver();
        break;
      default:
        break;
    }
  }

  private drawTitle(): void {
    const { ctx } = this;
    ctx.fillStyle = "rgba(11,14,20,0.48)";
    ctx.fillRect(0, 0, FIELD_W, FIELD_H);
    ctx.fillStyle = COLORS.text;
    ctx.textAlign = "center";
    ctx.font = "108px monospace";
    ctx.shadowBlur = 18;
    ctx.shadowColor = COLORS.ball;
    ctx.fillText("CAROM", FIELD_CENTER_X, 180);
    ctx.shadowBlur = 0;
    ctx.fillStyle = COLORS.subtext;
    ctx.font = "26px monospace";
    ctx.fillText("NEON PADDLE DUEL", FIELD_CENTER_X, 226);
    this.drawMenu(MENU_ITEMS.title, 324);
    ctx.fillStyle = COLORS.subtext;
    ctx.font = "18px monospace";
    ctx.fillText("M to mute  |  ` for debug overlay", FIELD_CENTER_X, 632);
  }

  private drawMenu(items: { label: string; action: MenuAction }[], startY: number): void {
    const { ctx } = this;
    items.forEach((item, index) => {
      const selected = this.game.state.menuIndex === index;
      ctx.textAlign = "center";
      ctx.font = selected ? "34px monospace" : "28px monospace";
      ctx.fillStyle = selected ? COLORS.text : COLORS.subtext;
      if (selected) {
        ctx.shadowBlur = 14;
        ctx.shadowColor = COLORS.obstacle;
        ctx.fillText("> " + item.label + " <", FIELD_CENTER_X, startY + index * 62);
        ctx.shadowBlur = 0;
      } else {
        ctx.fillText(item.label, FIELD_CENTER_X, startY + index * 62);
      }
    });
  }

  private drawHowTo(): void {
    const { ctx } = this;
    ctx.fillStyle = "rgba(11,14,20,0.78)";
    ctx.fillRect(120, 78, FIELD_W - 240, FIELD_H - 156);
    ctx.strokeStyle = COLORS.net;
    ctx.lineWidth = 2;
    ctx.strokeRect(120, 78, FIELD_W - 240, FIELD_H - 156);
    ctx.textAlign = "left";
    ctx.fillStyle = COLORS.text;
    ctx.font = "44px monospace";
    ctx.fillText("HOW TO PLAY", 168, 150);
    ctx.fillStyle = COLORS.subtext;
    ctx.font = "22px monospace";
    const lines = [
      "W/S or Up/Down move the left paddle in Solo.",
      "In Versus, player two uses Up/Down on the right paddle.",
      "A paddle's vertical motion at impact adds spin to the ball.",
      "Spin curves the flight after contact, even through wall and obstacle bounces.",
      "The two amber mid-field bars are fixed obstacles for bank shots.",
      "First to 11 wins, but only with a lead of 2 or more.",
      "Esc or P pauses. M mutes on any screen.",
      "",
      "Press Enter, Space, or Esc to return.",
    ];
    lines.forEach((line, index) => {
      ctx.fillText(line, 168, 220 + index * 42);
    });
  }

  private drawCountdown(): void {
    const { ctx } = this;
    const remain = Math.max(0, this.game.state.ball.countdown);
    const text = remain > 2 / 3 ? "3" : remain > 1 / 3 ? "2" : "1";
    ctx.textAlign = "center";
    ctx.font = "120px monospace";
    ctx.fillStyle = COLORS.text;
    ctx.globalAlpha = 0.76 + Math.sin(this.game.countdownFlash) * 0.14;
    ctx.fillText(text, FIELD_CENTER_X, FIELD_CENTER_Y + 38);
    ctx.globalAlpha = 1;
  }

  private drawPaused(): void {
    const { ctx } = this;
    ctx.fillStyle = "rgba(11,14,20,0.66)";
    ctx.fillRect(0, 0, FIELD_W, FIELD_H);
    ctx.textAlign = "center";
    ctx.fillStyle = COLORS.text;
    ctx.font = "72px monospace";
    ctx.fillText("PAUSED", FIELD_CENTER_X, 220);
    this.drawMenu(MENU_ITEMS.paused, 332);
  }

  private drawMatchOver(): void {
    const { ctx } = this;
    ctx.fillStyle = "rgba(11,14,20,0.72)";
    ctx.fillRect(0, 0, FIELD_W, FIELD_H);
    ctx.textAlign = "center";
    ctx.fillStyle = this.game.state.winner === "left" ? COLORS.p1 : COLORS.p2;
    ctx.font = "68px monospace";
    ctx.fillText(this.game.state.winner === "left" ? "PLAYER ONE WINS" : this.game.state.mode === "solo" ? "AI WINS" : "PLAYER TWO WINS", FIELD_CENTER_X, 210);
    ctx.fillStyle = COLORS.text;
    ctx.font = "30px monospace";
    ctx.fillText(`${this.game.state.score.p1}  :  ${this.game.state.score.p2}`, FIELD_CENTER_X, 270);
    this.drawMenu(MENU_ITEMS.matchover, 380);
  }

  private drawDebugOverlay(): void {
    const { ctx } = this;
    const snap = this.game.snapshot();
    const lines = [
      `screen: ${snap.screen}`,
      `mode: ${snap.mode}`,
      `score: ${snap.score.p1}-${snap.score.p2}`,
      `winner: ${snap.winner ?? "null"}`,
      `muted: ${snap.muted}`,
      `left: cy=${snap.paddles.left.cy.toFixed(1)} vy=${snap.paddles.left.vy.toFixed(1)}`,
      `right: cy=${snap.paddles.right.cy.toFixed(1)} vy=${snap.paddles.right.vy.toFixed(1)}`,
      `ball: x=${snap.ball.x.toFixed(1)} y=${snap.ball.y.toFixed(1)}`,
      `      vx=${snap.ball.vx.toFixed(1)} vy=${snap.ball.vy.toFixed(1)}`,
      `      speed=${snap.ball.speed.toFixed(1)} spin=${snap.ball.spin.toFixed(1)} held=${snap.ball.held}`,
      `simTime: ${snap.simTime.toFixed(3)}`,
    ];
    ctx.fillStyle = "rgba(11,14,20,0.84)";
    ctx.fillRect(18, 18, 440, 236);
    ctx.strokeStyle = COLORS.net;
    ctx.lineWidth = 2;
    ctx.strokeRect(18, 18, 440, 236);
    ctx.fillStyle = COLORS.text;
    ctx.font = "18px monospace";
    ctx.textAlign = "left";
    lines.forEach((line, index) => ctx.fillText(line, 34, 48 + index * 18));
  }
}

function roundedRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

const app = document.querySelector<HTMLDivElement>("#app");
if (!app) throw new Error("Missing #app root.");

const canvas = document.createElement("canvas");
app.appendChild(canvas);

let renderer!: Renderer;
const game = new CaromGame(() => renderer.render());
renderer = new Renderer(canvas, game);

function tick(now: number): void {
  game.frame(now);
  renderer.resize();
  renderer.render();
  requestAnimationFrame(tick);
}

const keyMap = new Set([
  "ArrowUp",
  "ArrowDown",
  "KeyW",
  "KeyS",
  "Enter",
  "Space",
  "Escape",
  "KeyP",
  "KeyM",
  "Backquote",
]);

window.addEventListener("keydown", (event) => {
  if (!keyMap.has(event.code)) return;
  event.preventDefault();
  if (event.repeat && !["ArrowUp", "ArrowDown", "KeyW", "KeyS"].includes(event.code)) return;
  game.keyDown(event.code);
});

window.addEventListener("keyup", (event) => {
  if (!keyMap.has(event.code)) return;
  event.preventDefault();
  game.keyUp(event.code);
});

window.addEventListener("resize", () => renderer.resize());

const api = {
  version: 1 as const,
  reset: (options?: { seed?: number }) => game.reset(options?.seed),
  step: (ticks: number) => game.step(ticks),
  setAutoStep: (enabled: boolean) => game.setAutoStep(enabled),
  snapshot: () => game.snapshot(),
  startMatch: (mode: Mode) => game.startMatch(mode, true),
  serve: () => game.serveNow(),
  setScore: (p1: number, p2: number) => game.setScore(p1, p2),
  setPaddle: (side: Side, state: Partial<PaddleState>) => game.setPaddle(side, state),
  setBall: (index: number, state: Partial<Pick<BallState, "x" | "y" | "vx" | "vy" | "spin">>) => game.setBall(index, state),
  setAiControl: (enabled: boolean) => game.setAiControl(enabled),
  keyDown: (code: string) => game.keyDown(code),
  keyUp: (code: string) => game.keyUp(code),
  press: (code: string) => game.press(code),
};

Object.defineProperty(window, "__carom", {
  value: api,
  configurable: false,
  enumerable: true,
  writable: false,
});

declare global {
  interface Window {
    __carom: typeof api;
  }
}

renderer.resize();
renderer.render();
requestAnimationFrame(tick);
