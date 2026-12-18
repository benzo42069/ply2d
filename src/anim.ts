import type { FrameSource, Volume } from "./types.js";

// ---------------------------------------------------------------------------------------------
// Flipbook: frame-by-frame voxel animation (walk cycles, idles, effects)
// ---------------------------------------------------------------------------------------------

export type ClipDirection = "forward" | "reverse" | "pingpong" | "pingpong_reverse";

/** A named range of frames, e.g. an Aseprite tag. `from`/`to` are inclusive frame indices. */
export interface FlipbookClip {
  name: string;
  from: number;
  to: number;
  direction?: ClipDirection;
  /** How many times to play the clip; 0 or omitted = forever. */
  repeat?: number;
}

export interface FlipbookOptions {
  frames: Volume[];
  /** Per-frame durations in ms, or one duration for every frame (default 100). */
  durations?: number[] | number;
  /** Named clips (Aseprite tags work as-is). */
  clips?: FlipbookClip[];
  /** Clip to start with (default: all frames, forward, looping). */
  clip?: string;
  /** Start playing immediately (default true). */
  autoplay?: boolean;
  /** Playback rate multiplier (default 1; must be >= 0, use a reverse clip to play backwards). */
  speed?: number;
  /** Called whenever the shown frame changes. */
  onFrame?: (frame: number, flipbook: Flipbook) => void;
  /** Called when a clip with a finite `repeat` finishes. */
  onEnd?: (clip: string | null, flipbook: Flipbook) => void;
}

export interface Flipbook extends FrameSource {
  readonly frames: readonly Volume[];
  /** Index of the frame currently shown. */
  readonly frame: number;
  /** Volume of the frame currently shown. */
  readonly volume: Volume;
  /** Name of the clip playing, or null for the whole sequence. */
  readonly clip: string | null;
  readonly playing: boolean;
  speed: number;
  /** Advance by `dt` seconds; returns true when the shown frame changed. */
  update(dt: number): boolean;
  /**
   * Play a clip from its start (switching clips, or replaying a finished one); playing the current clip
   * while paused resumes it. Omit `name` to resume; `null` plays the whole sequence.
   */
  play(name?: string | null, opts?: { restart?: boolean }): void;
  pause(): void;
  /** Jump to an absolute frame index and stop. */
  seek(frame: number): void;
  readonly clips: readonly FlipbookClip[];
}

function sequenceOf(from: number, to: number, dir: ClipDirection): number[] {
  const fwd: number[] = [];
  for (let i = from; i <= to; i++) fwd.push(i);
  if (dir === "forward") return fwd;
  const rev = [...fwd].reverse();
  if (dir === "reverse") return rev;
  // Ping-pong without repeating the turning frames: 0 1 2 3 2 1 | 0 1 2 3 2 1 ...
  if (dir === "pingpong") return fwd.length > 1 ? [...fwd, ...rev.slice(1, -1)] : fwd;
  return rev.length > 1 ? [...rev, ...fwd.slice(1, -1)] : rev;
}

/**
 * Play a list of voxel volumes as a frame animation. Pass it to `createSpriteStack({ frames })`,
 * `<SpriteStack frames>` or a scene entity (`frames`), or call `update(dt)` yourself.
 *
 * @example
 * const { frames, durations, tags } = await parseAsepriteFrames(bytes);
 * const walk = createFlipbook({ frames, durations, clips: tags, clip: "walk" });
 */
export function createFlipbook(opts: FlipbookOptions): Flipbook {
  const frames = opts.frames.slice();
  if (frames.length === 0) throw new RangeError("createFlipbook needs at least one frame");
  const n = frames.length;
  const durs = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const d = Array.isArray(opts.durations) ? opts.durations[i] ?? 100 : opts.durations ?? 100;
    durs[i] = Number.isFinite(d) && d > 0 ? d : 100;
  }
  const clips = (opts.clips ?? []).map((c) => ({
    name: c.name,
    from: Math.max(0, Math.min(n - 1, Math.floor(c.from))),
    to: Math.max(0, Math.min(n - 1, Math.floor(c.to))),
    direction: c.direction ?? "forward",
    repeat: c.repeat ?? 0,
  }));
  for (const c of clips) if (c.from > c.to) [c.from, c.to] = [c.to, c.from];

  let clipName: string | null = null;
  let seq: number[] = sequenceOf(0, n - 1, "forward");
  let repeatTotal = 0; // 0 = forever
  let pos = 0; // index into seq
  let loops = 0;
  let acc = 0; // ms into the current frame
  let playing = opts.autoplay ?? true;
  if (opts.speed !== undefined && !(Number.isFinite(opts.speed) && opts.speed >= 0)) {
    throw new RangeError(`flipbook speed must be a finite number >= 0, got ${opts.speed}`);
  }
  let speed = opts.speed ?? 1;
  let frame = seq[0];
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((f) => f());
  const cycleMs = () => { let t = 0; for (const f of seq) t += durs[f]; return t; };
  // Finite ping-pong clips come to rest on their first frame (the turn back home completes).
  const restFrame = (): number => {
    const c = clipName ? clips.find((k) => k.name === clipName) : undefined;
    return c && (c.direction === "pingpong" || c.direction === "pingpong_reverse") ? seq[0] : seq[seq.length - 1];
  };
  const finish = () => {
    playing = false;
    acc = 0;
    pos = seq.indexOf(restFrame());
    frame = restFrame();
  };

  const fb: Flipbook = {
    get frames() { return frames; },
    get frame() { return frame; },
    get volume() { return frames[frame]; },
    get clip() { return clipName; },
    get playing() { return playing; },
    get speed() { return speed; },
    set speed(v: number) {
      if (!Number.isFinite(v) || v < 0) throw new RangeError(`flipbook speed must be a finite number >= 0, got ${v}`);
      speed = v;
    },
    get clips() { return clips; },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    update(dt) {
      if (!playing || !(dt > 0) || speed === 0) return false;
      const start = frame;
      acc += dt * 1000 * speed;
      // Catch up after long pauses (tab switch) in O(frames), firing callbacks for at most one cycle.
      const cycle = cycleMs();
      if (acc >= durs[frame] + cycle) {
        if (repeatTotal > 0) {
          // Remaining time in the whole clip from the start of the current frame.
          let rest = 0;
          for (let k = pos; k < seq.length; k++) rest += durs[seq[k]];
          rest += (repeatTotal - loops - 1) * cycle;
          if (acc >= rest) {
            finish();
            opts.onEnd?.(clipName, fb);
            if (frame !== start) opts.onFrame?.(frame, fb);
            return frame !== start;
          }
        }
        // Skip whole cycles, keeping the phase within the current cycle.
        const whole = Math.floor((acc - durs[frame]) / cycle);
        acc -= whole * cycle;
        loops += whole;
      }
      while (acc >= durs[frame]) {
        acc -= durs[frame];
        if (pos + 1 < seq.length) {
          pos++;
        } else {
          loops++;
          if (repeatTotal > 0 && loops >= repeatTotal) {
            finish();
            if (frame !== start) opts.onFrame?.(frame, fb);
            opts.onEnd?.(clipName, fb);
            return frame !== start;
          }
          pos = 0;
        }
        frame = seq[pos];
        opts.onFrame?.(frame, fb);
      }
      return frame !== start;
    },
    play(name, { restart = false } = {}) {
      const before = frame, wasPlaying = playing;
      if (name === undefined) {
        if (restart) { pos = 0; loops = 0; acc = 0; frame = seq[0]; }
        else if (!playing && repeatTotal > 0 && loops >= repeatTotal) { pos = 0; loops = 0; acc = 0; frame = seq[0]; } // replay a finished clip
        playing = true;
      } else if (name === null) {
        if (clipName !== null || restart) {
          clipName = null; seq = sequenceOf(0, n - 1, "forward"); repeatTotal = 0;
          pos = Math.max(0, seq.indexOf(frame)); loops = 0; acc = 0;
          if (restart) { pos = 0; frame = seq[0]; }
        }
        playing = true;
      } else {
        const c = clips.find((k) => k.name === name);
        if (!c) throw new RangeError(`Unknown flipbook clip "${name}" (have: ${clips.map((k) => k.name).join(", ") || "none"})`);
        const finished = repeatTotal > 0 && loops >= repeatTotal;
        if (clipName !== name || restart || finished) {
          clipName = name;
          seq = sequenceOf(c.from, c.to, c.direction);
          repeatTotal = c.repeat;
          pos = 0; loops = 0; acc = 0;
          frame = seq[0];
        }
        playing = true;
      }
      if (frame !== before) opts.onFrame?.(frame, fb);
      if (frame !== before || playing !== wasPlaying) notify();
    },
    pause() {
      if (!playing) return;
      playing = false;
      notify();
    },
    seek(f) {
      const idx = Math.max(0, Math.min(n - 1, Math.floor(f)));
      playing = false;
      acc = 0;
      const p = seq.indexOf(idx);
      if (p >= 0) pos = p;
      else {
        // Outside the current clip: switch to the whole sequence so play() continues from here.
        clipName = null; seq = sequenceOf(0, n - 1, "forward"); repeatTotal = 0; loops = 0; pos = idx;
      }
      const changed = frame !== idx;
      frame = idx;
      if (changed) opts.onFrame?.(frame, fb);
      notify();
    },
  };
  if (opts.clip) {
    const c = clips.find((k) => k.name === opts.clip);
    if (!c) throw new RangeError(`Unknown flipbook clip "${opts.clip}"`);
    clipName = c.name;
    seq = sequenceOf(c.from, c.to, c.direction);
    repeatTotal = c.repeat;
    frame = seq[0];
  }
  return fb;
}

// ---------------------------------------------------------------------------------------------
// Easing
// ---------------------------------------------------------------------------------------------

export type EaseFn = (t: number) => number;

const outBounce: EaseFn = (t) => {
  const n1 = 7.5625, d1 = 2.75;
  if (t < 1 / d1) return n1 * t * t;
  if (t < 2 / d1) return n1 * (t -= 1.5 / d1) * t + 0.75;
  if (t < 2.5 / d1) return n1 * (t -= 2.25 / d1) * t + 0.9375;
  return n1 * (t -= 2.625 / d1) * t + 0.984375;
};

/** Standard easing curves (t in 0..1). `steps(n)` gives a stop-motion feel that suits pixel art. */
export const EASINGS = {
  linear: (t: number) => t,
  inQuad: (t: number) => t * t,
  outQuad: (t: number) => 1 - (1 - t) * (1 - t),
  inOutQuad: (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2),
  inCubic: (t: number) => t * t * t,
  outCubic: (t: number) => 1 - (1 - t) ** 3,
  inOutCubic: (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2),
  inSine: (t: number) => 1 - Math.cos((t * Math.PI) / 2),
  outSine: (t: number) => Math.sin((t * Math.PI) / 2),
  inOutSine: (t: number) => -(Math.cos(Math.PI * t) - 1) / 2,
  inExpo: (t: number) => (t === 0 ? 0 : 2 ** (10 * t - 10)),
  outExpo: (t: number) => (t === 1 ? 1 : 1 - 2 ** (-10 * t)),
  inBack: (t: number) => 2.70158 * t * t * t - 1.70158 * t * t,
  outBack: (t: number) => 1 + 2.70158 * (t - 1) ** 3 + 1.70158 * (t - 1) ** 2,
  outElastic: (t: number) => (t === 0 || t === 1 ? t : 2 ** (-10 * t) * Math.sin((t * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1),
  outBounce,
  inBounce: (t: number) => 1 - outBounce(1 - t),
} satisfies Record<string, EaseFn>;

export type EaseName = keyof typeof EASINGS;

/** Stepped easing: holds each of `n` levels, like animating on twos. */
export const steps = (n: number): EaseFn => {
  const k = Math.max(1, Math.floor(n));
  return (t) => (t >= 1 ? 1 : Math.floor(t * k) / k);
};

const easeOf = (e: EaseName | EaseFn | undefined): EaseFn =>
  typeof e === "function" ? e : EASINGS[e ?? "inOutSine"] ?? EASINGS.linear;

// ---------------------------------------------------------------------------------------------
// Timeline: keyframed tweens on any numeric property
// ---------------------------------------------------------------------------------------------

/** Anything with numeric properties: a scene entity, a pose object, `controllerTarget(ctrl)`... */
export type TweenTarget = Record<string, unknown>;

/**
 * Where a step starts (same conventions as GSAP): a time in seconds; omitted = at the end of the
 * timeline so far; `">"` = when the previous step ends; `"<"` = together with the previous step;
 * `"+=0.2"` / `"-=0.1"` = relative to the end of the timeline so far.
 */
export type TimelinePosition = number | ">" | "<" | `+=${number}` | `-=${number}`;

export interface TweenOptions {
  /** Seconds (default 0.5). */
  duration?: number;
  ease?: EaseName | EaseFn;
  at?: TimelinePosition;
  /** Explicit start values; otherwise each property's value when the tween first runs. */
  from?: Record<string, number>;
}

export interface TimelineOptions {
  /** `true` loops forever, a number loops that many extra times (default: play once). */
  loop?: boolean | number;
  /** Ping-pong when looping (default false). */
  yoyo?: boolean;
  autoplay?: boolean;
  onComplete?: (tl: Timeline) => void;
  onEvent?: (name: string, tl: Timeline) => void;
}

export interface Timeline {
  /** Tween numeric properties of `target` to the given values. Chainable. */
  to(target: TweenTarget, props: Record<string, number>, opts?: TweenOptions): Timeline;
  /** Fire `onEvent(name)` (and any `on(name)` listener) at a position. Chainable. */
  event(name: string, at?: TimelinePosition): Timeline;
  /** Call a function at a position. Chainable. */
  call(fn: (tl: Timeline) => void, at?: TimelinePosition): Timeline;
  /** Extend the timeline by `seconds` of nothing (the next default-positioned step starts after it). Chainable. */
  wait(seconds: number): Timeline;
  on(name: string, fn: (tl: Timeline) => void): () => void;
  /** Advance by `dt` seconds. Returns true while the timeline is still running. */
  update(dt: number): boolean;
  /** Jump to time `t` (seconds), applying tween values; events between are not fired. */
  seek(t: number): void;
  play(): void;
  pause(): void;
  /** Rewind to 0 and play. */
  restart(): void;
  readonly duration: number;
  readonly time: number;
  readonly progress: number;
  readonly playing: boolean;
}

interface Step {
  kind: "tween" | "event" | "call";
  start: number;
  end: number;
  target?: TweenTarget;
  props?: Array<{ key: string; to: number; from: number | undefined; captured: boolean }>;
  ease?: EaseFn;
  name?: string;
  fn?: (tl: Timeline) => void;
}

/**
 * A sequence of tweens and events. Deterministic: driving it with the same `dt` values always
 * produces the same results, so it works in fixed-step game loops and tests.
 *
 * @example
 * const tl = createTimeline({ loop: true })
 *   .to(pose, { yaw: Math.PI }, { duration: 1, ease: "inOutCubic" })
 *   .event("land")
 *   .to(pose, { spread: 1.6 }, { duration: 0.3, ease: "outBack", at: "-=0.1" });
 */
export function createTimeline(opts: TimelineOptions = {}): Timeline {
  const steps: Step[] = [];
  const listeners = new Map<string, Set<(tl: Timeline) => void>>();
  let duration = 0;
  let lastStart = 0, lastEnd = 0;
  let time = 0; // position within the current pass
  let direction = 1;
  let passes = 0;
  let playing = opts.autoplay ?? true;
  let done = false;
  let zeroFired = false; // events at t = 0 fired for the current forward pass
  const maxPasses = opts.loop === true ? Infinity : typeof opts.loop === "number" ? 1 + Math.max(0, Math.floor(opts.loop)) : 1;

  const resolveAt = (at: TimelinePosition | undefined): number => {
    if (at === undefined) return duration;
    if (at === ">") return lastEnd;
    if (at === "<") return lastStart;
    if (typeof at === "number") return Math.max(0, at);
    const rel = Number(at.slice(2));
    if (!Number.isFinite(rel)) throw new RangeError(`Bad timeline position "${at}"`);
    return Math.max(0, at.startsWith("+=") ? duration + rel : duration - rel);
  };
  const add = (st: Step) => {
    steps.push(st);
    lastStart = st.start; lastEnd = st.end;
    if (st.end > duration) duration = st.end;
  };

  // Start values are resolved up front, in start order: each tween starts from the value earlier tweens
  // on the same property produce at its start time (or the property's value when first evaluated). This
  // makes results independent of how `update` slices time.
  const baseVals = new Map<TweenTarget, Map<string, number>>();
  let primed = 0;
  const prime = () => {
    if (primed === steps.length) return;
    const order = steps
      .map((st, i) => ({ st, i }))
      .filter((x) => x.st.kind === "tween")
      .sort((a, b) => a.st.start - b.st.start || a.i - b.i)
      .map((x) => x.st);
    for (let oi = 0; oi < order.length; oi++) {
      const st = order[oi];
      for (const p of st.props!) {
        if (p.captured) continue;
        let m = baseVals.get(st.target!);
        if (!m) { m = new Map(); baseVals.set(st.target!, m); }
        if (!m.has(p.key)) { const cur = Number(st.target![p.key]); m.set(p.key, Number.isFinite(cur) ? cur : 0); }
        let v = m.get(p.key)!;
        for (let oj = 0; oj < oi; oj++) {
          const e = order[oj];
          if (e.target !== st.target) continue;
          const q = e.props!.find((x) => x.key === p.key);
          if (!q) continue;
          const span = e.end - e.start;
          const k = span <= 0 ? 1 : Math.max(0, Math.min(1, (st.start - e.start) / span));
          v = q.from! + (q.to - q.from!) * e.ease!(k);
        }
        p.from = v;
        p.captured = true;
      }
    }
    primed = steps.length;
  };

  const applyTween = (st: Step, t: number) => {
    const span = st.end - st.start;
    const k = span <= 0 ? 1 : Math.max(0, Math.min(1, (t - st.start) / span));
    const e = st.ease!(k);
    const target = st.target!;
    for (const p of st.props!) target[p.key] = p.from! + (p.to - p.from!) * e;
  };
  const fire = (st: Step) => {
    if (st.kind === "call") st.fn!(tl);
    else if (st.name !== undefined) {
      opts.onEvent?.(st.name, tl);
      listeners.get(st.name)?.forEach((f) => f(tl));
    }
  };

  // Evaluate the whole timeline at time `t`: properties first get the start value of the earliest
  // tween that touches them (if it has captured one), then every tween begun by `t` applies in start
  // order, so later steps on the same property win.
  const applyAt = (t: number) => {
    prime();
    for (let i = steps.length - 1; i >= 0; i--) {
      const st = steps[i];
      if (st.kind !== "tween" || st.start <= t) continue;
      for (const p of st.props!) if (p.captured) st.target![p.key] = p.from!;
    }
    for (const st of steps) if (st.kind === "tween" && st.start <= t) applyTween(st, t);
  };

  const tl: Timeline = {
    to(target, props, o = {}) {
      const dur = Math.max(0, o.duration ?? 0.5);
      const start = resolveAt(o.at);
      add({
        kind: "tween", start, end: start + dur, target, ease: easeOf(o.ease),
        props: Object.entries(props).map(([key, to]) => ({ key, to, from: o.from?.[key], captured: o.from?.[key] !== undefined })),
      });
      return tl;
    },
    event(name, at) { const t = resolveAt(at); add({ kind: "event", start: t, end: t, name }); return tl; },
    call(fn, at) { const t = resolveAt(at); add({ kind: "call", start: t, end: t, fn }); return tl; },
    wait(seconds) { const t = duration + Math.max(0, seconds); lastStart = duration; lastEnd = t; duration = t; return tl; },
    on(name, fn) {
      let set = listeners.get(name);
      if (!set) { set = new Set(); listeners.set(name, set); }
      set.add(fn);
      return () => set!.delete(fn);
    },
    update(dt) {
      if (!playing || done || !(dt > 0)) return playing && !done;
      prime();
      let remaining = dt;
      for (let guard = 0; guard < 100000 && remaining > 0 && !done; guard++) {
        if (direction > 0 && time === 0 && !zeroFired) {
          zeroFired = true;
          for (const st of steps) if (st.kind !== "tween" && st.start === 0) fire(st);
          if (!playing) break;
        }
        const prev = time;
        const toEdge = direction > 0 ? duration - time : time;
        // Advance event by event so an event/call that pauses the timeline stops it right there.
        let toEvent = Infinity;
        for (const st of steps) {
          if (st.kind === "tween") continue;
          const d = direction > 0 ? st.start - time : time - st.start;
          if (d > 0 && d < toEvent) toEvent = d;
        }
        const stepDt = Math.min(remaining, toEdge, toEvent);
        time += stepDt * direction;
        remaining -= stepDt;
        // Snap float drift onto the edges so events placed exactly at the start/end still fire.
        if (direction > 0 && time >= duration - 1e-9) time = duration;
        else if (direction < 0 && time <= 1e-9) time = 0;
        // Fire instantaneous steps crossed in this slice (forward: (prev, time]; backward: [time, prev)).
        for (const st of steps) {
          if (st.kind === "tween") continue;
          const crossed = direction > 0 ? st.start > prev && st.start <= time : st.start < prev && st.start >= time;
          if (crossed) fire(st);
        }
        applyAt(time);
        if (!playing) break; // paused by an event/call
        const atEdge = direction > 0 ? time >= duration : time <= 0;
        if (atEdge) {
          passes++;
          if (passes >= maxPasses) {
            done = true;
            playing = false;
            opts.onComplete?.(tl);
          } else if (opts.yoyo) {
            direction = -direction;
          } else {
            time = 0;
            zeroFired = false; // t = 0 events fire again at the start of the next pass
            applyAt(0);
          }
        }
        if (duration === 0) break;
      }
      return playing && !done;
    },
    seek(t) {
      time = Math.max(0, Math.min(duration, t));
      applyAt(time);
    },
    play() { if (done) return; playing = true; },
    pause() { playing = false; },
    restart() {
      time = 0; direction = 1; passes = 0; done = false; playing = true; zeroFired = false;
      applyAt(0);
    },
    get duration() { return duration; },
    get time() { return time; },
    get progress() { return duration > 0 ? time / duration : 1; },
    get playing() { return playing && !done; },
  };
  return tl;
}

/**
 * Wrap a sprite-stack controller as a tween target with `yaw`, `pitch`, `roll` and `spread`
 * properties, so timelines can animate it: `tl.to(controllerTarget(ctrl), { yaw: 3 })`.
 */
export function controllerTarget(ctrl: {
  getPose(): { yaw: number; pitch: number; roll: number };
  setPose(p: Partial<{ yaw: number; pitch: number; roll: number }>): void;
  update(o: { spread?: number }): void;
}, { spread: spread0 = 1 }: { /** The controller's current `spread` option (default 1). */ spread?: number } = {}): TweenTarget {
  let spread = spread0;
  return {
    get yaw() { return ctrl.getPose().yaw; },
    set yaw(v: number) { ctrl.setPose({ yaw: v }); },
    get pitch() { return ctrl.getPose().pitch; },
    set pitch(v: number) { ctrl.setPose({ pitch: v }); },
    get roll() { return ctrl.getPose().roll; },
    set roll(v: number) { ctrl.setPose({ roll: v }); },
    get spread() { return spread; },
    set spread(v: number) { spread = v; ctrl.update({ spread: v }); },
  };
}
