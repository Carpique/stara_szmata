/** The avatar's fixed proportions, in metres. MediaPipe only ever supplies directions, so these never change. */
export const BODY = {
  height: 1.75,
  ankleHeight: 0.07,
  shin: 0.42,
  thigh: 0.42,
  hipHalfWidth: 0.095,
  spine: 0.5,
  shoulderHalfWidth: 0.185,
  upperArm: 0.27,
  forearm: 0.25,
  hand: 0.08,
  foot: 0.16,
} as const;

export const RADIUS = {
  head: 0.09, neck: 0.05, clavicle: 0.055,
  upperArm: 0.045, forearm: 0.036, hand: 0.04,
  thigh: 0.07, shin: 0.05, foot: 0.035,
} as const;

/** The torso: horizontal capsules stacked along the spine (`at`: 0 pelvis, 1 shoulder line). */
export const TORSO = [
  { name: 'pelvis', at: 0.02, half: 0.085, radius: 0.105 },
  { name: 'waist', at: 0.26, half: 0.06, radius: 0.1 },
  { name: 'ribs', at: 0.52, half: 0.07, radius: 0.108 },
  { name: 'chest', at: 0.78, half: 0.08, radius: 0.11 },
] as const;

/** What the solver has to know about a body. */
export interface Body {
  size: Record<keyof typeof BODY, number>;
  radius: { head: number; upperArm: number; forearm: number; foot: number };
  torso: readonly { at: number; half: number; radius: number }[];
  /** a head big enough for raised arms to run into: a sideways capsule, `up` from the shoulder line */
  bigHead?: { up: number; half: number; radius: number };
}

export const PLAIN_BODY: Body = { size: BODY, radius: RADIUS, torso: TORSO };

/** Room kept between the arms and the torso, so that fabric between them isn't crushed. */
export const ARM_CLEARANCE = 0.02;
