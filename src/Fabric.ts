import { ClothPresets, createClothGrid, createWorld, type ClothBody, type World } from 'nedo-web-sim';
import { createGeometryFromCloth, createThreeBinding, createThreeSyncGroup, getWebGPUDevice, type ThreeBinding, type ThreeSyncGroup } from 'nedo-web-sim/three';
import { DoubleSide, Mesh, MeshStandardMaterial, type Scene, type WebGPURenderer } from 'three/webgpu';

/**
 * Steps per simulated second. More of them let the hands move less in each, so that they go through the fabric less
 * easily, but cost more. Each has to take the GPU less than 1 / rate, or the fabric slows down.
 */
export const STEP_RATES = [60, 90, 120, 180, 240];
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

/**
 * How the fabric collides with itself. off: folds go through each other. light: they push each other apart, but what is
 * near what is only looked up once per step, so fast ones can slip through. full: it is looked up again whenever the
 * fabric has moved 0.425 of the search distance, and it can't move further at once; that costs the most, and slows its
 * escape from fast hands.
 */
export const SELF_COLLISION = ['off', 'light', 'full'] as const;

/** Folds push each other apart when they are closer than this (m). */
const FOLD_DISTANCE = 0.0025;
/** The range of the search distance (m): it has to be more than `FOLD_DISTANCE`; the most is what the library's guide uses for clothes. */
export const SEARCH_DISTANCE = { min: 0.003, max: 0.014 };

/** What can only be changed by starting the simulation over. */
export interface SimulationOptions {
  /** steps per simulated second */
  stepRate: number;
  selfCollision: (typeof SELF_COLLISION)[number];
  /** how near (m) parts of the fabric have to be to each other to be looked at for self-collision */
  searchDistance: number;
}

/** The simulation, and the one piece of fabric in it. All use of nedo-web-sim's cloth is in here. */
export class Fabric {
  private body: ClothBody | null = null;
  private mesh: Mesh | null = null;
  private binding: ThreeBinding | null = null;
  private restarts = 0;
  private readonly look = new MeshStandardMaterial({ side: DoubleSide, roughness: 0.8 });

  private constructor(
    private _world: World,
    private group: ThreeSyncGroup,
    private simulation: SimulationOptions,
    private readonly renderer: WebGPURenderer,
    private readonly scene: Scene,
  ) {}

  /** `renderer` has to be initialised: the simulation shares its GPU device. */
  static async create(renderer: WebGPURenderer, scene: Scene, simulation: SimulationOptions) {
    const o = { ...simulation };
    const world = await createFabricWorld(renderer, o);
    return new Fabric(world, createThreeSyncGroup({ renderer, world }), o, renderer, scene);
  }

  /** The current simulation; `restart` replaces it. */
  get world() {
    return this._world;
  }

  /** s */
  get dt() {
    return this._world.fixedDt;
  }

  /**
   * Starts over with a new simulation. The fabric is gone after that, and the new world has no colliders but the ground.
   * False if a later call got ahead of this one.
   */
  async restart(simulation: SimulationOptions) {
    const request = ++this.restarts;
    const o = { ...simulation };
    const world = await createFabricWorld(this.renderer, o);
    if (request !== this.restarts) {
      world.dispose();
      return false;
    }
    this.destroy();
    this.group.dispose();
    this._world.dispose();
    this._world = world;
    this.simulation = o;
    this.group = createThreeSyncGroup({ renderer: this.renderer, world });
    return true;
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
    this.body = this.world.addCloth({ positions: grid.positions, triangles: grid.triangles, material: physics(o.material), selfContact: this.simulation.selfCollision !== 'off' });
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

  /** Runs `substeps` of `dt` and hands the new shape to the renderer, all on the GPU. */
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

async function createFabricWorld(renderer: WebGPURenderer, { stepRate, selfCollision, searchDistance }: SimulationOptions) {
  const device = getWebGPUDevice(renderer);
  if (!device) throw new Error('WebGPU is not available in this browser');
  const world = await createWorld({
    device,
    fixedDt: 1 / stepRate,
    solverIterations: 5,
    precision: 'auto',
    kinematicInterpolation: true,
    // the library guide's settings for clothing on an animated character
    contact: {
      refreshMode: selfCollision === 'light' ? 'substep' : 'dat-exact',
      analyticSurfaceContact: true,
      queryRadius: searchDistance,
      clothContactRadius: FOLD_DISTANCE,
      clothContactStiffness: 400,
      bodyContactRadius: 0.009,
      bodyContactStiffness: 1600,
      restExclusionRadius: 0.016,
    },
    preloadPipelines: ['cloth', 'selfContact', 'skinning', 'analyticSurface'],
  });
  world.addCollider({ type: 'plane', normal: [0, 1, 0], offset: 0, friction: 0.6 });
  return world;
}
