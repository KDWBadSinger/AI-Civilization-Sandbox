import type { Terrain, Tile, World } from "./types";

type WorldGeography = {
  tileByCoord: ReadonlyMap<string, Tile>;
  tilesByProvince: ReadonlyMap<string, readonly Tile[]>;
  provinceAdjacency: ReadonlyMap<string, ReadonlySet<string>>;
  dominantTerrain: ReadonlyMap<string, Terrain>;
  resourceSites: ReadonlyMap<string, number>;
};

const geographyByTiles = new WeakMap<World["tiles"], WorldGeography>();

/** 索引开局确定的地形和省界。领土易手只修改所有权，存档载入后会按新地块数组重建索引。 */
export function getWorldGeography(world: World): WorldGeography {
  const cached = geographyByTiles.get(world.tiles);
  if (cached) return cached;

  const tileByCoord = new Map(world.tiles.map((tile) => [`${tile.x},${tile.y}`, tile]));
  const provinces = new Map<string, Tile[]>();
  const adjacency = new Map<string, Set<string>>();
  for (const tile of world.tiles) {
    if (!tile.provinceId) continue;
    const provinceTiles = provinces.get(tile.provinceId) ?? [];
    provinceTiles.push(tile);
    provinces.set(tile.provinceId, provinceTiles);

    const neighbors = [tileByCoord.get(`${tile.x + 1},${tile.y}`), tileByCoord.get(`${tile.x},${tile.y + 1}`)];
    for (const neighbor of neighbors) {
      if (!neighbor?.provinceId || neighbor.provinceId === tile.provinceId) continue;
      addNeighbor(adjacency, tile.provinceId, neighbor.provinceId);
      addNeighbor(adjacency, neighbor.provinceId, tile.provinceId);
    }
  }

  const dominantTerrain = new Map<string, Terrain>();
  const resourceSites = new Map<string, number>();
  for (const [provinceId, tiles] of provinces) {
    const terrainCounts = new Map<Terrain, number>();
    let sites = 0;
    for (const tile of tiles) {
      terrainCounts.set(tile.terrain, (terrainCounts.get(tile.terrain) ?? 0) + 1);
      if (tile.resource) sites += 1;
    }
    const terrain = [...terrainCounts].sort(([, a], [, b]) => b - a)[0][0];
    dominantTerrain.set(provinceId, terrain);
    resourceSites.set(provinceId, sites);
  }

  const geography = { tileByCoord, tilesByProvince: provinces, provinceAdjacency: adjacency, dominantTerrain, resourceSites };
  geographyByTiles.set(world.tiles, geography);
  return geography;
}

function addNeighbor(adjacency: Map<string, Set<string>>, provinceId: string, neighborId: string) {
  const neighbors = adjacency.get(provinceId) ?? new Set<string>();
  neighbors.add(neighborId);
  adjacency.set(provinceId, neighbors);
}
