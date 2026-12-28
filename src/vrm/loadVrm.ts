import { VRMHumanoidLoaderPlugin, type VRMHumanoid } from '@pixiv/three-vrm';
import { MeshStandardMaterial, SkinnedMesh, type Material, type MeshBasicMaterial, type Object3D } from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';

export interface VrmModel {
  /** in its T-pose, facing +z, its left at +x */
  scene: Object3D;
  humanoid: VRMHumanoid;
}

/** Only the skeleton of the VRM extensions is used: the scene's lights and shadows need ordinary materials. */
export function createVrmLoader() {
  return new GLTFLoader().register((parser) => new VRMHumanoidLoaderPlugin(parser));
}

export async function loadVrm(url: string): Promise<VrmModel> {
  return prepareVrm(await createVrmLoader().loadAsync(url));
}

export function prepareVrm(gltf: GLTF): VrmModel {
  const { scene } = gltf;
  const humanoid = gltf.userData.vrmHumanoid as VRMHumanoid | null;
  if (!humanoid) throw new Error('the avatar is not a VRM model');
  const looks = new Map<Material, Material>();
  scene.traverse((o) => {
    if (!(o instanceof SkinnedMesh)) return;
    const swap = (m: Material) => {
      if (!looks.has(m)) looks.set(m, lit(m as MeshBasicMaterial));
      return looks.get(m)!;
    };
    o.material = Array.isArray(o.material) ? o.material.map(swap) : swap(o.material);
    o.castShadow = o.receiveShadow = true;
    o.frustumCulled = false; // its bounds are the T-pose's
  });
  scene.add(humanoid.normalizedHumanBonesRoot);
  if (gltf.parser.json.extensions?.VRM) scene.rotation.y = Math.PI; // VRM 0 models face -z
  scene.updateMatrixWorld(true);
  return { scene, humanoid };
}

const lit = ({ map, color, side, transparent, alphaTest }: MeshBasicMaterial) =>
  new MeshStandardMaterial({ map, color, side, transparent, alphaTest, roughness: 0.75 });
