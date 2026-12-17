export interface PhaserImageLike {
  setRotation(radians?: number): this;
  setTint(topLeft?: number): this;
  setTintFill(topLeft?: number): this;
  clearTint(): this;
  setAlpha(topLeft?: number): this;
}

export interface PhaserContainerLike {
  x: number;
  y: number;
  visible: boolean;
  setScale(x?: number, y?: number): this;
  setPosition(x?: number, y?: number): this;
  setDepth(value: number): this;
  setVisible(value: boolean): this;
  add(child: PhaserImageLike | PhaserContainerLike): this;
  addAt(child: PhaserImageLike | PhaserContainerLike, index?: number): this;
  destroy(fromScene?: boolean): void;
}

export interface PhaserSceneLike {
  add: {
    container(x?: number, y?: number): PhaserContainerLike;
    image(x: number, y: number, texture: string, frame?: string | number): PhaserImageLike;
  };
}

export interface SpriteStackOptions {
  /** Initial yaw rotation in radians (default `0`). */
  yaw?: number;
  /** Vertical orthographic pitch squash in `(0.1..1]` (default `0.68`). */
  squash?: number;
  /** Vertical pixel spacing per slice (default `1`). */
  spacing?: number;
  /** Multiplicative slice separation for exploded views (default `1`). */
  spread?: number;
  /** Initial elevation offset in slice units (default `0`). */
  z?: number;
  /** Continuous yaw spin in radians/sec when `update(dtSec)` is called (default `0`). */
  autoSpin?: number;
  /** Render a projected ground shadow behind the slices (default `true`). */
  shadow?: boolean;
  /** 24-bit RGB hex shadow fill color (default `0x141a24`). */
  shadowColor?: number;
  /** Shadow opacity in `[0..1]` (default `0.28`). */
  shadowAlpha?: number;
  /** `[x, y]` shadow offset per unit of slice height (default `[0.4, 0.22]`). */
  shadowOffset?: [number, number];
  /** Subtle bottom-to-top darkening strength in `[0..0.5]` (default `0.12`). */
  heightShade?: number;
}

/**
 * Orthographic sprite-stack display object for Phaser 3.
 * Rotates each slice before applying Y-squash on its parent container so turns never shear sideways.
 *
 * @example
 * const car = new SpriteStack(this, 240, 160, "car", 14, { autoSpin: 0.4 });
 * car.explode();
 * // Inside Phaser.Scene#update(time, delta):
 * car.update(delta / 1000);
 */
export declare class SpriteStack {
  readonly scene: PhaserSceneLike;
  readonly textureKey: string;
  readonly slices: number;
  readonly container: PhaserContainerLike;
  readonly pivots: PhaserContainerLike[];
  readonly layers: PhaserImageLike[];
  readonly shadowPivots: PhaserContainerLike[];
  readonly shadowLayers: PhaserImageLike[];

  x: number;
  y: number;
  z: number;
  visible: boolean;
  yaw: number;
  squash: number;
  spacing: number;
  spread: number;
  autoSpin: number;
  shadow: boolean;
  shadowColor: number;
  shadowAlpha: number;
  shadowOffset: [number, number];
  heightShade: number;

  constructor(
    scene: PhaserSceneLike,
    x: number,
    y: number,
    textureKey: string,
    slices: number,
    opts?: SpriteStackOptions,
  );

  setPosition(x: number, y: number, z?: number): this;
  /** Trigger a damped spring burst separating slices vertically. Call `update(dtSec)` each frame. */
  explode(strength?: number): this;
  /** Restore initial yaw and settle any active explode burst. */
  resetPose(): this;
  /** Advance `autoSpin` and `explode()` spring physics. Pass elapsed seconds (e.g. `delta / 1000`). */
  update(dtSec: number): void;
  destroy(): void;
}
