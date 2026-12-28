import type { Collider, World } from 'nedo-web-sim';
import { CapsuleGeometry, Group, Mesh, MeshStandardMaterial, Quaternion, Vector3, type Object3D } from 'three/webgpu';
import { RADIUS, TORSO } from './pose/body';
import type { Joint, PoseSolver } from './pose/PoseSolver';

const Y = new Vector3(0, 1, 0);

/** The capsules between two joints; the torso's are added from `TORSO`. */
const LIMB_PARTS: [Joint, Joint, number][] = [
  ['headLow', 'headHigh', RADIUS.head],
  ['neck', 'headLow', RADIUS.neck],
  ['leftShoulder', 'rightShoulder', RADIUS.clavicle],
  ...(['left', 'right'] as const).flatMap((s): [Joint, Joint, number][] => [
    [`${s}Shoulder`, `${s}Elbow`, RADIUS.upperArm],
    [`${s}Elbow`, `${s}Wrist`, RADIUS.forearm],
    [`${s}Wrist`, `${s}Hand`, RADIUS.hand],
    [`${s}Hip`, `${s}Knee`, RADIUS.thigh],
    [`${s}Knee`, `${s}Ankle`, RADIUS.shin],
    [`${s}Ankle`, `${s}Toe`, RADIUS.foot],
  ]),
];

interface Part {
  mesh: Mesh;
  collider: Collider | null;
  length: number;
  radius: number;
  ends: (a: Vector3, b: Vector3) => void;
  /** the part's direction, and the rotation that takes +Y there */
  dir: Vector3;
  rotation: Quaternion;
}

/** A body that follows a solver's joints, and that the fabric collides with. */
export interface Character {
  readonly object: Object3D;
  readonly solver: PoseSolver;
  /** Moves what is drawn to the solver's joints. */
  draw(): void;
  /** Moves what the fabric feels to where the body is drawn; `teleport`: without sweeping the fabric along. */
  collide(teleport?: boolean): void;
  /** Makes the fabric of a simulation feel the body; any one before has to be disposed or left. */
  moveTo(world: World): void;
  /** Takes the body out of the simulation it is in. */
  leave(world: World): void;
}

/** The body as capsules: what is drawn is exactly what the fabric collides with. */
export class Avatar implements Character {
  readonly object = new Group();
  private readonly parts: Part[] = [];

  constructor(readonly solver: PoseSolver) {
    const { joints } = solver;
    const material = new MeshStandardMaterial({ color: 0x8c8f96, roughness: 0.75 });
    const add = (radius: number, ends: Part['ends']) => {
      ends(_a, _b);
      const length = _a.distanceTo(_b);
      const mesh = new Mesh(new CapsuleGeometry(radius, length, 8, 24), material);
      mesh.castShadow = mesh.receiveShadow = true;
      this.object.add(mesh);
      const dir = _b.clone().sub(_a).normalize();
      this.parts.push({ mesh, collider: null, length, radius, ends, dir, rotation: new Quaternion().setFromUnitVectors(Y, dir) });
    };
    for (const [from, to, radius] of LIMB_PARTS) add(radius, (a, b) => { a.copy(joints[from]); b.copy(joints[to]); });
    for (const { at, half, radius } of TORSO) {
      add(radius, (a, b) => {
        solver.torsoPart(at, _centre, _axis);
        a.copy(_centre).addScaledVector(_axis, -half);
        b.copy(_centre).addScaledVector(_axis, half);
      });
    }
    this.draw();
  }

  moveTo(world: World) {
    for (const p of this.parts) p.collider = addCapsule(world, p.length, p.radius);
    this.collide(true);
  }

  leave(world: World) {
    for (const p of this.parts) {
      if (p.collider) world.removeCollider(p.collider);
      p.collider = null;
    }
  }

  draw() {
    for (const p of this.parts) {
      p.ends(_a, _b);
      _dir.subVectors(_b, _a).normalize();
      // turn on from the last direction: a rotation straight from +Y would spin wildly near -Y (hanging arms)
      p.rotation.premultiply(_turn.setFromUnitVectors(p.dir, _dir)).normalize();
      p.dir.copy(_dir);
      _a.add(_b).multiplyScalar(0.5);
      p.mesh.position.copy(_a);
      p.mesh.quaternion.copy(p.rotation);
    }
  }

  collide(teleport = false) {
    for (const { collider, mesh: { position: p, quaternion: q } } of this.parts) {
      collider?.setTransform([p.x, p.y, p.z], [q.x, q.y, q.z, q.w], { teleport });
    }
  }
}

/** Upright, so that its rotation is simply +Y -> the part's direction, as for the mesh. */
export const addCapsule = (world: World, length: number, radius: number) =>
  length < 1e-6 ? world.addCollider({ type: 'sphere', center: [0, 0, 0], radius, friction: 0.5 }) : world.addCollider({ type: 'capsule', a: [0, -length / 2, 0], b: [0, length / 2, 0], radius, friction: 0.5 });

const _a = new Vector3();
const _b = new Vector3();
const _dir = new Vector3();
const _centre = new Vector3();
const _axis = new Vector3();
const _turn = new Quaternion();
