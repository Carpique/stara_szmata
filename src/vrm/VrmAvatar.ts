import type { VRMHumanBoneName } from '@pixiv/three-vrm';
import type { Collider, World } from 'nedo-web-sim';
import { CapsuleGeometry, Group, Matrix4, Mesh, MeshBasicMaterial, Quaternion, Vector3 } from 'three/webgpu';
import { addCapsule, type Character } from '../Avatar';
import type { Directions } from '../pose/directions';
import { PoseSolver } from '../pose/PoseSolver';
import { fitCapsules } from './fitCapsules';
import type { VrmModel } from './loadVrm';

const Y = new Vector3(0, 1, 0);
const SIDES = ['left', 'right'] as const;

interface Part {
  /** in the bone; upright like the collider, which gets its place and rotation */
  mesh: Mesh;
  collider: Collider | null;
  length: number;
  radius: number;
}

/** A VRM model. The fabric doesn't collide with its mesh but with capsules that are fitted to it and move with its bones. */
export class VrmAvatar implements Character {
  readonly object = new Group();
  readonly solver: PoseSolver;
  private readonly parts: Part[] = [];
  /** where the bones are in the T-pose */
  private readonly rest = new Map<VRMHumanBoneName, Vector3>();
  /** from the middle between the legs' joints to the hips' */
  private readonly hipsOffset: Vector3;
  private readonly restSpine: Vector3;
  /** how far each bone has turned from the T-pose, in the world */
  private readonly turned = new Map<VRMHumanBoneName, Quaternion>();
  /** the model's own turn, to face +z */
  private readonly facing: Quaternion;

  constructor(private readonly model: VrmModel, pose: Directions) {
    const { scene, humanoid } = model;
    const { capsules, body } = fitCapsules(model);
    this.solver = new PoseSolver(pose, body);
    this.object.add(scene);
    this.facing = scene.quaternion.clone();
    for (const [name, bone] of Object.entries(humanoid.normalizedHumanBones)) {
      if (bone) this.rest.set(name as VRMHumanBoneName, bone.node.getWorldPosition(new Vector3()));
    }
    const legs = this.restMiddle('UpperLeg');
    this.hipsOffset = this.rest.get('hips')!.clone().sub(legs);
    this.restSpine = this.restMiddle('UpperArm').sub(legs).normalize();

    const material = new MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.35, depthTest: false });
    for (const { bone, a, b, radius } of capsules) {
      const length = a.distanceTo(b);
      const mesh = new Mesh(new CapsuleGeometry(radius, length, 4, 12), material);
      mesh.visible = false;
      const node = humanoid.getNormalizedBoneNode(bone)!;
      const direction = length > 1e-6 ? b.clone().sub(a).normalize() : Y;
      _matrix.compose(a.clone().add(b).multiplyScalar(0.5), _turn.setFromUnitVectors(Y, direction), _one);
      _matrix.premultiply(_inverse.copy(node.matrixWorld).invert()).decompose(mesh.position, mesh.quaternion, mesh.scale);
      node.add(mesh);
      this.parts.push({ mesh, collider: null, length, radius });
    }
    this.draw();
  }

  showCapsules(visible: boolean) {
    for (const { mesh } of this.parts) mesh.visible = visible;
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
    const { joints: j } = this.solver;
    const side = _side.subVectors(j.leftHip, j.rightHip).normalize();
    const hips = this.turn('hips', null, frame(_turn, side, Y, 'x'));
    // the spine bends mostly at its foot, so that the shoulders get to where the solver has them
    const across = _across.subVectors(j.leftShoulder, j.rightShoulder).normalize();
    frame(_rest, _x.set(1, 0, 0), this.restSpine, 'y').invert();
    const chest = frame(_chest, across, _dir.subVectors(j.neck, j.pelvis).normalize(), 'y').multiply(_rest);
    const spine = (['spine', 'chest', 'upperChest'] as const).filter((b) => this.rest.has(b));
    let last: VRMHumanBoneName = 'hips';
    spine.forEach((b, i) => {
      this.turn(b, last, _turn.slerpQuaternions(hips, chest, 1 - 0.3 * (1 - (i + 1) / spine.length)));
      last = b;
    });
    const head = frame(_head, across, _dir.subVectors(j.headHigh, j.headLow).normalize(), 'y');
    if (this.rest.has('neck')) {
      this.turn('neck', last, _turn.slerpQuaternions(chest, head, 0.5));
      this.turn('head', 'neck', head);
    } else this.turn('head', last, head);

    const { humanoid } = this.model;
    const node = humanoid.getNormalizedBoneNode('hips')!;
    node.position.copy(this.hipsOffset).applyQuaternion(hips).add(j.pelvis).applyQuaternion(_turn.copy(this.facing).invert());
    this.object.updateMatrixWorld(true);

    for (const s of SIDES) {
      const collarbone = humanoid.getNormalizedBoneNode(`${s}Shoulder`);
      if (collarbone) this.point(`${s}Shoulder`, last, `${s}UpperArm`, _position.setFromMatrixPosition(collarbone.matrixWorld), j[`${s}Shoulder`]);
      this.point(`${s}UpperArm`, collarbone ? `${s}Shoulder` : last, `${s}LowerArm`, j[`${s}Shoulder`], j[`${s}Elbow`]);
      this.point(`${s}LowerArm`, `${s}UpperArm`, `${s}Hand`, j[`${s}Elbow`], j[`${s}Wrist`]);
      this.point(`${s}UpperLeg`, 'hips', `${s}LowerLeg`, j[`${s}Hip`], j[`${s}Knee`]);
      this.point(`${s}LowerLeg`, `${s}UpperLeg`, `${s}Foot`, j[`${s}Knee`], j[`${s}Ankle`]);
      // the feet stay flat on the ground, pointing where the hips do
      this.turn(`${s}Foot`, `${s}LowerLeg`, frame(_turn, side, Y, 'y'));
    }

    humanoid.update();
    this.object.updateMatrixWorld(true);
  }

  collide(teleport = false) {
    for (const { collider, mesh } of this.parts) {
      mesh.matrixWorld.decompose(_position, _turn, _scale);
      collider?.setTransform([_position.x, _position.y, _position.z], [_turn.x, _turn.y, _turn.z, _turn.w], { teleport });
    }
  }

  /** Turns a bone from its T-pose by `by`, in the world; what is between it and `parent` stays as it is. */
  private turn(bone: VRMHumanBoneName, parent: VRMHumanBoneName | null, by: Quaternion) {
    let turned = this.turned.get(bone);
    if (!turned) this.turned.set(bone, (turned = new Quaternion()));
    turned.copy(by);
    const { quaternion } = this.model.humanoid.getNormalizedBoneNode(bone)!;
    quaternion.copy(this.facing).invert();
    if (parent) quaternion.multiply(_inverseTurn.copy(this.turned.get(parent)!).invert());
    quaternion.multiply(turned).multiply(this.facing);
    return turned;
  }

  /** Turns a bone with its parent, and then the shortest way for the `next` one to be in the direction from `a` to `b`. */
  private point(bone: VRMHumanBoneName, parent: VRMHumanBoneName, next: VRMHumanBoneName, a: Vector3, b: Vector3) {
    const base = this.turned.get(parent)!;
    _from.subVectors(this.rest.get(next)!, this.rest.get(bone)!).normalize().applyQuaternion(base);
    this.turn(bone, parent, _turn.setFromUnitVectors(_from, _dir.subVectors(b, a).normalize()).multiply(base));
  }

  private restMiddle(joint: 'UpperLeg' | 'UpperArm') {
    return this.rest.get(`left${joint}`)!.clone().add(this.rest.get(`right${joint}`)!).multiplyScalar(0.5);
  }
}

/** The rotation that takes +x to `x` and +y to `y`; where they aren't at right angles, only `keep` gets there exactly. */
function frame(out: Quaternion, x: Vector3, y: Vector3, keep: 'x' | 'y') {
  _fx.copy(x);
  _fy.copy(y);
  if (keep === 'x') _fy.addScaledVector(_fx, -_fy.dot(_fx)).normalize();
  else _fx.addScaledVector(_fy, -_fx.dot(_fy)).normalize();
  return out.setFromRotationMatrix(_matrix.makeBasis(_fx, _fy, _fz.crossVectors(_fx, _fy)));
}

const _one = new Vector3(1, 1, 1);
const _matrix = new Matrix4();
const _inverse = new Matrix4();
const _position = new Vector3();
const _scale = new Vector3();
const _side = new Vector3();
const _across = new Vector3();
const _x = new Vector3();
const _dir = new Vector3();
const _from = new Vector3();
const _fx = new Vector3();
const _fy = new Vector3();
const _fz = new Vector3();
const _turn = new Quaternion();
const _inverseTurn = new Quaternion();
const _rest = new Quaternion();
const _chest = new Quaternion();
const _head = new Quaternion();
