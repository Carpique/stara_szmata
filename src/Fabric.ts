import { ClothPresets, createClothGrid, createWorld, type ClothBody, type World } from 'nedo-web-sim';
import { createGeometryFromCloth, createThreeBinding, createThreeSyncGroup, getWebGPUDevice, type ThreeBinding, type ThreeSyncGroup } from 'nedo-web-sim/three';
import { DoubleSide, Mesh, MeshStandardMaterial, type Scene, type WebGPURenderer } from 'three/webgpu';

/** On an M4 the default fabric needs the GPU for 23 ms per 33 ms at this step; at 1/120 s it needs 34. */
export const FIXED_DT = 1 / 90;
/**
 * How much every fabric resists stretching (N/m): 25 times the library's silk, about the most its guide uses for clothes.
 * More made little difference. Sudden moves still go through the fabric: they jump over it between two steps.
 */
const STRENGTH = { triKe: 200, triKa: 400 };

export type FabricMaterial = keyof typeof ClothPresets;
export const FABRIC_MATERIALS = Object.keys(ClothPresets) as FabricMaterial[];

export interface FabricOptions {
  material: FabricMaterial;
  color: string;
  /** m */
  width: number;
  length: number;
  dropHeight: number;
  /** distance between the simulated points, m */
  spacing: number;
}

/** The simulation, and the one piece of fabric in it. All use of nedo-web-sim's cloth is in here. */
export class Fabric {
  private body: ClothBody | null = null;
  private mesh: Mesh | null = null;
  private binding: ThreeBinding | null = null;
  private readonly group: ThreeSyncGroup;
  private readonly look = new MeshStandardMaterial({ side: DoubleSide, roughness: 0.8 });

  private constructor(readonly world: World, private readonly renderer: WebGPURenderer, private readonly scene: Scene) {
    this.group = createThreeSyncGroup({ renderer, world });
    world.addCollider({ type: 'plane', normal: [0, 1, 0], offset: 0, friction: 0.6 });
  }

  /** `renderer` has to be initialised: the simulation shares its GPU device. */
  static async create(renderer: WebGPURenderer, scene: Scene) {
    const device = getWebGPUDevice(renderer);
    if (!device) throw new Error('WebGPU is not available in this browser');
    const world = await createWorld({
      device,
      fixedDt: FIXED_DT,
      solverIterations: 5,
      precision: 'auto',
      kinematicInterpolation: true,
      // the library guide's settings for clothing on an animated character
      contact: {
        refreshMode: 'dat-exact',
        analyticSurfaceContact: true,
        queryRadius: 0.014,
        clothContactRadius: 0.0025,
        clothContactStiffness: 400,
        bodyContactRadius: 0.009,
        bodyContactStiffness: 1600,
        restExclusionRadius: 0.016,
      },
      preloadPipelines: ['cloth', 'selfContact', 'skinning', 'analyticSurface'],
    });
    return new Fabric(world, renderer, scene);
  }

  get vertexCount() {
    return this.body?.vertexCount ?? 0;
  }

  /** Destroys the fabric there is and drops a new one, its middle above `over`. */
  drop(o: FabricOptions, over: { x: number; z: number }) {
    this.destroy();
    const grid = createClothGrid({
      width: o.width,
      height: o.length,
      segmentsX: Math.round(o.width / o.spacing),
      segmentsY: Math.round(o.length / o.spacing),
      center: [over.x, o.dropHeight, over.z],
      rotationY: (Math.random() - 0.5) * 0.6,
    });
    this.body = this.world.addCloth({ positions: grid.positions, triangles: grid.triangles, material: physics(o.material) });
    this.mesh = new Mesh(createGeometryFromCloth(grid.positions, grid.triangles, grid.uvs), this.look);
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    this.scene.add(this.mesh);
    this.binding = createThreeBinding({ renderer: this.renderer, world: this.world, body: this.body, mesh: this.mesh });
    this.group.add(this.binding);
    this.setColor(o.color);
  }

  setMaterial(material: FabricMaterial) {
    this.body?.setMaterial(physics(material));
  }

  setColor(color: string) {
    this.look.color.set(color);
  }

  /** Runs `substeps` of `FIXED_DT` and hands the new shape to the renderer, all on the GPU. */
  step(substeps: number) {
    this.group.stepAndSync(substeps);
  }

  /** How much there is to simulate, for the log. */
  async state() {
    const { simTime } = this.world;
    const { activeVtPairs, activeEePairs, vtOverflow, eeOverflow, nanDetected } = await this.world.readDiagnostics();
    return { simTime, points: this.vertexCount, activeVtPairs, activeEePairs, vtOverflow, eeOverflow, nanDetected };
  }

  readPositions() {
    return this.body ? this.body.readPositions() : Promise.resolve(new Float32Array());
  }

  destroy() {
    if (!this.body || !this.mesh || !this.binding) return;
    this.scene.remove(this.mesh);
    this.group.remove(this.binding);
    this.binding.dispose();
    this.world.removeBody(this.body);
    this.mesh.geometry.dispose();
    this.body = this.mesh = this.binding = null;
  }
}

const physics = (m: FabricMaterial) => ({ ...ClothPresets[m], ...STRENGTH, strainDamping: 0.0015 });
