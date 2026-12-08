import type { SimulationState } from "./turnSimulation";
import type { World } from "./types";

const storageKey = "ai-civilization:saved-game:v1";

type SavedWorld = Omit<World, "cityById" | "nationById" | "provinceById">;
type GameSnapshot = { version: 1; world: SavedWorld; simulation: SimulationState };

export type SavedGame = { world: World; simulation: SimulationState };

/** 保存完整回合状态。查询索引在读取时由对应数组重新构建。 */
export function saveGame(storage: Storage, { world, simulation }: SavedGame) {
  const snapshot: GameSnapshot = {
    version: 1,
    world: {
      seed: world.seed, width: world.width, height: world.height,
      tiles: world.tiles, nations: world.nations, provinces: world.provinces, cities: world.cities,
      provinceEdges: world.provinceEdges, nationEdges: world.nationEdges,
    },
    simulation,
  };
  storage.setItem(storageKey, JSON.stringify(snapshot));
}

/** 读取当前版本存档，并恢复索引与地图实体之间的引用。 */
export function loadGame(storage: Storage): SavedGame | undefined {
  const raw = storage.getItem(storageKey);
  if (raw === null) return undefined;

  const snapshot = JSON.parse(raw) as Partial<GameSnapshot> | null;
  const savedWorld = snapshot?.world;
  const simulation = snapshot?.simulation;
  if (snapshot?.version !== 1 || !savedWorld || !simulation ||
      typeof savedWorld.seed !== "string" || !Number.isSafeInteger(savedWorld.width) ||
      !Number.isSafeInteger(savedWorld.height) || savedWorld.width <= 0 || savedWorld.height <= 0 ||
      !Array.isArray(savedWorld.tiles) || savedWorld.tiles.length !== savedWorld.width * savedWorld.height ||
      !Array.isArray(savedWorld.nations) || !Array.isArray(savedWorld.provinces) || !Array.isArray(savedWorld.cities) ||
      !Array.isArray(savedWorld.nationEdges) || !Array.isArray(savedWorld.provinceEdges) ||
      !Number.isSafeInteger(simulation.elapsedMonths) || simulation.elapsedMonths < 0 ||
      !Number.isSafeInteger(simulation.mapRevision) || !Array.isArray(simulation.events) ||
      !Array.isArray(simulation.tributePayments) || !simulation.nationStockpiles || !simulation.nationPolicies ||
      !simulation.nationRelations || !simulation.defeatedNations || !simulation.military || !simulation.spies ||
      !Array.isArray(simulation.diplomacy?.wars) || !Array.isArray(simulation.diplomacy.alliances) ||
      !Array.isArray(simulation.diplomacy.vassalContracts) || !Array.isArray(simulation.diplomacy.truces) ||
      !Array.isArray(simulation.diplomacy.proposals)) {
    throw new Error("Invalid game snapshot");
  }

  const world: World = {
    ...savedWorld,
    cityById: new Map(savedWorld.cities.map((city) => [city.id, city])),
    nationById: new Map(savedWorld.nations.map((nation) => [nation.id, nation])),
    provinceById: new Map(savedWorld.provinces.map((province) => [province.id, province])),
  };
  return { world, simulation };
}
