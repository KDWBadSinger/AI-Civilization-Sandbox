import { useEffect, useMemo, useRef, useState } from "react";
import { Application, Assets, Container, Graphics, Sprite, Text, type Texture } from "pixi.js";
import { getTileMonthlyYield } from "../world/economy";
import { getLocalizedName, localizeResource, type Language } from "../world/localization";
import { isNationDefeated } from "../world/nationStatus";
import type { MapEdge, Tile, World } from "../world/types";
import type { ArmyGroup } from "../world/war";

export type MapMode = "political" | "terrain" | "resources";

type WorldMapProps = {
  world: World;
  mapMode: MapMode;
  mapRevision: number;
  armyGroups: ArmyGroup[];
  selectedCityId?: string;
  selectedProvinceId?: string;
  onSelectCity: (cityId: string) => void;
  onSelectProvince: (provinceId: string | undefined) => void;
  language: Language;
};

type ResourceTooltip = {
  x: number;
  y: number;
  label: string;
};

type MapScene = {
  app: Application;
  world: World;
  viewport: Container;
  base: Container;
  armyPaths: Graphics;
  armies: Graphics;
  armyLabels: Container;
  selection: Graphics;
};

type DeskBounds = { x: number; y: number; size: number; mapWidth: number; mapHeight: number };

const TILE_SIZE = 14;
const SHEET_MARGIN = 18;
const MIN_SCALE = 0.08;
const MAX_SCALE = 4.5;
const DESK_WIDTH_RATIO = 1.40;
const commandDeskUrl = new URL("../assets/command-desk.jpg", import.meta.url).href;

const terrainColors = {
  ocean: 0x315f8f,
  coast: 0x4a89a8,
  plain: 0x88a95f,
  forest: 0x477457,
  hill: 0x9a8d65,
  mountain: 0x7d7f85,
  desert: 0xc9b06b,
};

const resourceColors = {
  grain: 0xe7d66f,
  timber: 0x2f5f3f,
  iron: 0xc6cad1,
  coal: 0x33363d,
  oil: 0x18191d,
};

export function WorldMap({
  armyGroups,
  mapRevision,
  world,
  mapMode,
  onSelectCity,
  onSelectProvince,
  selectedCityId,
  selectedProvinceId,
  language,
}: WorldMapProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  // React can retain the previous scene during a refresh while Pixi initializes a new canvas.
  const activeApplicationRef = useRef<Application | null>(null);
  const modeRef = useRef({ mapMode, language });
  const [scene, setScene] = useState<MapScene>();
  const [mapFailed, setMapFailed] = useState(false);
  const tileByCoord = useMemo(
    () => new Map(world.tiles.map((tile) => [`${tile.x},${tile.y}`, tile])),
    [world],
  );
  const [zoom, setZoom] = useState(1);
  const [minimumZoom, setMinimumZoom] = useState(MIN_SCALE);
  const [resourceTooltip, setResourceTooltip] = useState<ResourceTooltip | undefined>();
  const deskBounds = useMemo(() => getDeskBounds(world), [world]);

  useEffect(() => {
    modeRef.current = { mapMode, language };
    setResourceTooltip(undefined);
  }, [mapMode, language]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) {
      return;
    }

    let disposed = false;
    let resizeFrame = 0;
    let resizeObserver: ResizeObserver | undefined;
    let app: Application | undefined;

    const setup = async () => {
      const pixiApp = new Application();
      await pixiApp.init({
        antialias: true,
        autoDensity: true,
        autoStart: false,
        backgroundAlpha: 0,
        resolution: Math.min(window.devicePixelRatio || 1, 2),
      });

      if (disposed) {
        pixiApp.destroy(true, { children: true });
        return;
      }

      app = pixiApp;
      activeApplicationRef.current = pixiApp;
      host.appendChild(pixiApp.canvas);
      syncRendererSize(pixiApp, host);

      const viewport = new Container();
      pixiApp.stage.addChild(viewport);

      const desk = new Container({ eventMode: "none" });
      const wood = new Graphics().rect(deskBounds.x, deskBounds.y, deskBounds.size, deskBounds.size).fill(0x3a251a);
      desk.addChild(wood);
      const base = new Container();
      const armyPaths = new Graphics();
      const armies = new Graphics();
      const armyLabels = new Container();
      const selection = new Graphics();
      viewport.addChild(desk, createMapSheet(world), base, armyPaths, armies, armyLabels, selection);
      setZoom(centerWorld(pixiApp, viewport, deskBounds));
      setMinimumZoom(getMinimumCameraScale(pixiApp, deskBounds));
      setScene({ app: pixiApp, world, viewport, base, armyPaths, armies, armyLabels, selection });

      void Assets.load<Texture>(commandDeskUrl).then((texture) => {
        if (disposed) return;
        const background = new Sprite(texture);
        background.position.set(deskBounds.x, deskBounds.y);
        background.setSize(deskBounds.size, deskBounds.size);
        desk.addChild(background);
        pixiApp.render();
      }).catch((error: unknown) => {
        if (!disposed) console.warn("Unable to load the command desk; using the default surface.", error);
      });

      let dragging = false;
      let lastPointer = { x: 0, y: 0 };
      let dragStart = { x: 0, y: 0 };

      pixiApp.stage.eventMode = "static";
      pixiApp.stage.hitArea = pixiApp.screen;

      pixiApp.stage.on("pointerdown", (event) => {
        if (event.button !== 0 || dragging) return;
        dragging = true;
        lastPointer = { x: event.global.x, y: event.global.y };
        dragStart = lastPointer;
      });

      pixiApp.stage.on("pointermove", (event) => {
        if (!dragging) {
          const { mapMode: activeMode, language: activeLanguage } = modeRef.current;
          const tooltip = getResourceTooltip(event.global, viewport, tileByCoord, activeMode, activeLanguage);
          setResourceTooltip(tooltip);
          return;
        }

        setResourceTooltip(undefined);
        const dx = event.global.x - lastPointer.x;
        const dy = event.global.y - lastPointer.y;
        viewport.position.set(viewport.x + dx, viewport.y + dy);
        keepDeskInView(pixiApp, viewport, deskBounds);
        pixiApp.render();
        lastPointer = { x: event.global.x, y: event.global.y };
      });

      const endDrag = (event?: { global: { x: number; y: number } }) => {
        if (event && dragging && distance(dragStart.x, dragStart.y, event.global.x, event.global.y) < 4) {
          const local = viewport.toLocal(event.global);
          const cityId = modeRef.current.mapMode === "political" ? cityAtPoint(local.x, local.y, world) : undefined;
          if (cityId) {
            onSelectCity(cityId);
            dragging = false;
            return;
          }

          const tileX = Math.floor(local.x / TILE_SIZE);
          const tileY = Math.floor(local.y / TILE_SIZE);
          const tile = tileByCoord.get(`${tileX},${tileY}`);
          onSelectProvince(tile?.provinceId);
        }

        dragging = false;
      };

      pixiApp.stage.on("pointerup", endDrag);
      pixiApp.stage.on("pointerupoutside", () => endDrag());
      pixiApp.stage.on("pointercancel", () => endDrag());

      const handleWheel = (event: WheelEvent) => {
        event.preventDefault();
        const bounds = pixiApp.canvas.getBoundingClientRect();
        const pointer = {
          x: event.clientX - bounds.left,
          y: event.clientY - bounds.top,
        };
        setResourceTooltip(undefined);
        setZoom(zoomAt(pixiApp, viewport, deskBounds, pointer, event.deltaY > 0 ? 0.9 : 1.1));
        pixiApp.render();
      };

      const handleMouseLeave = () => setResourceTooltip(undefined);

      pixiApp.canvas.addEventListener("wheel", handleWheel, { passive: false });
      pixiApp.canvas.addEventListener("mouseleave", handleMouseLeave);

      resizeObserver = new ResizeObserver(() => {
        window.cancelAnimationFrame(resizeFrame);
        resizeFrame = window.requestAnimationFrame(() => {
          const { width, height } = pixiApp.screen;
          syncRendererSize(pixiApp, host);
          viewport.position.set(viewport.x + (pixiApp.screen.width - width) / 2, viewport.y + (pixiApp.screen.height - height) / 2);
          const currentMinimumZoom = getMinimumCameraScale(pixiApp, deskBounds);
          setMinimumZoom(currentMinimumZoom);
          if (viewport.scale.x < currentMinimumZoom) {
            setZoom(zoomAt(pixiApp, viewport, deskBounds, { x: pixiApp.screen.width / 2, y: pixiApp.screen.height / 2 }, 1));
          } else {
            keepDeskInView(pixiApp, viewport, deskBounds);
          }
          pixiApp.stage.hitArea = pixiApp.screen;
          pixiApp.render();
        });
      });
      resizeObserver.observe(host);

      return () => {
        pixiApp.canvas.removeEventListener("wheel", handleWheel);
        pixiApp.canvas.removeEventListener("mouseleave", handleMouseLeave);
      };
    };

    let cleanupWheel: (() => void) | undefined;
    setMapFailed(false);
    void setup().then((cleanup) => {
      if (disposed) cleanup?.();
      else cleanupWheel = cleanup;
    }).catch((error: unknown) => {
      if (!disposed) {
        console.error("地图渲染初始化失败", error);
        setMapFailed(true);
      }
    });

    return () => {
      disposed = true;
      window.cancelAnimationFrame(resizeFrame);
      cleanupWheel?.();
      resizeObserver?.disconnect();
      if (activeApplicationRef.current === app) activeApplicationRef.current = null;
      app?.destroy(true, { children: true });
    };
  }, [world, onSelectCity, onSelectProvince, tileByCoord, deskBounds]);

  useEffect(() => {
    if (scene?.world !== world || scene.app !== activeApplicationRef.current) return;
    for (const layer of scene.base.removeChildren()) layer.destroy({ children: true });
    drawWorld(scene.base, world, mapMode, tileByCoord, language);
    scene.app.render();
  }, [scene, world, mapMode, mapRevision, tileByCoord, language]);

  useEffect(() => {
    if (scene?.world !== world || scene.app !== activeApplicationRef.current) return;
    const { armies, armyPaths, armyLabels } = scene;

    armies.clear();
    armyPaths.clear();
    for (const label of armyLabels.removeChildren()) label.destroy();
    if (mapMode === "political") {
      drawArmyGroups(armies, armyPaths, armyLabels, world, armyGroups);
    }
    scene.app.render();
  }, [scene, armyGroups, mapMode, mapRevision, world]);

  useEffect(() => {
    if (scene?.world !== world || scene.app !== activeApplicationRef.current) return;
    scene.selection.clear();
    drawSelectedProvince(scene.selection, selectedProvinceId, tileByCoord);
    drawSelectedCity(scene.selection, selectedCityId, world);
    scene.app.render();
  }, [scene, selectedCityId, selectedProvinceId, tileByCoord, world, mapRevision]);

  const changeZoom = (factor?: number) => {
    if (scene?.world !== world || scene.app !== activeApplicationRef.current) return;
    const { app, viewport } = scene;
    setZoom(factor === undefined ? centerWorld(app, viewport, deskBounds)
      : zoomAt(app, viewport, deskBounds, { x: app.screen.width / 2, y: app.screen.height / 2 }, factor));
    setResourceTooltip(undefined);
    app.render();
  };

  return (
    <div className="worldMap" ref={hostRef}>
      {mapFailed && <p className="mapFailure" role="status">Map rendering is unavailable.</p>}
      <div className="mapNavigation" role="group" aria-label="Map navigation">
        <button aria-label="Zoom out" disabled={!scene || zoom <= minimumZoom} onClick={() => changeZoom(0.8)} type="button">−</button>
        <button aria-label="Zoom in" disabled={!scene || zoom >= MAX_SCALE} onClick={() => changeZoom(1.25)} type="button">+</button>
        <button aria-label="Fit Map" disabled={!scene} onClick={() => changeZoom()} type="button">
          <span className="mapFitLabel">Fit Map</span>
          <span className="mapFitIcon" aria-hidden="true">⛶</span>
        </button>
      </div>
      <div className="mapHint"><span className="mapHintInstructions">Drag to pan / Wheel to zoom</span>{Math.round(zoom * 100)}%</div>
      {resourceTooltip && (
        <div className="resourceTooltip" style={{ left: resourceTooltip.x, top: resourceTooltip.y }}>
          {resourceTooltip.label}
        </div>
      )}
    </div>
  );
}

function zoomAt(app: Application, viewport: Container, desk: DeskBounds, pointer: { x: number; y: number }, factor: number) {
  const before = viewport.toLocal(pointer);
  const scale = clamp(viewport.scale.x * factor, getMinimumCameraScale(app, desk), MAX_SCALE);
  viewport.scale.set(scale);
  const after = viewport.toGlobal(before);
  viewport.position.set(viewport.x + pointer.x - after.x, viewport.y + pointer.y - after.y);
  keepDeskInView(app, viewport, desk);
  return scale;
}

function getDeskBounds(world: World): DeskBounds {
  const mapWidth = world.width * TILE_SIZE;
  const mapHeight = world.height * TILE_SIZE;
  const size = Math.max(mapWidth, mapHeight) * DESK_WIDTH_RATIO;
  return { x: (mapWidth - size) / 2, y: (mapHeight - size) / 2, size, mapWidth, mapHeight };
}

/** Keep a portion of the desk reachable when the camera is panned near its edges. */
function keepDeskInView(app: Application, viewport: Container, desk: DeskBounds) {
  const scale = viewport.scale.x;
  const { width, height } = app.screen;
  const horizontalMargin = Math.min(width * 0.14, desk.size * scale * 0.22);
  const verticalMargin = Math.min(height * 0.14, desk.size * scale * 0.22);

  viewport.position.set(
    clamp(viewport.x, horizontalMargin - (desk.x + desk.size) * scale, width - horizontalMargin - desk.x * scale),
    clamp(viewport.y, verticalMargin - (desk.y + desk.size) * scale, height - verticalMargin - desk.y * scale),
  );
}

function getResourceTooltip(
  globalPoint: { x: number; y: number },
  viewport: Container,
  tileByCoord: Map<string, Tile>,
  mapMode: MapMode,
  language: Language,
): ResourceTooltip | undefined {
  if (mapMode !== "resources") {
    return undefined;
  }

  const local = viewport.toLocal(globalPoint);
  const tileX = Math.floor(local.x / TILE_SIZE);
  const tileY = Math.floor(local.y / TILE_SIZE);
  const tile = tileByCoord.get(`${tileX},${tileY}`);
  const yieldValue = tile ? getTileMonthlyYield(tile) : undefined;

  if (!tile || !yieldValue) {
    return undefined;
  }

  const resourcePoint = {
    x: tileX * TILE_SIZE + TILE_SIZE * 0.72,
    y: tileY * TILE_SIZE + TILE_SIZE * 0.28,
  };
  const distanceToResource = distance(local.x, local.y, resourcePoint.x, resourcePoint.y);
  const hitRadius = mapMode === "resources" ? 7.5 : 5;

  if (distanceToResource > hitRadius) {
    return undefined;
  }

  return {
    x: globalPoint.x + 12,
    y: Math.max(12, globalPoint.y - 36),
    label: `${localizeResource(yieldValue.resource, language)} +${yieldValue.amount}${language === "zh" ? "/月" : "/month"}`,
  };
}

function createMapSheet(world: World) {
  const mapWidth = world.width * TILE_SIZE;
  const mapHeight = world.height * TILE_SIZE;
  const sheetWidth = mapWidth + SHEET_MARGIN * 2;
  const sheetHeight = mapHeight + SHEET_MARGIN * 2;
  const sheet = new Graphics();

  // Layer a broad shadow and a closer contact shadow beneath the paper.
  for (const [spread, opacity] of [[22, 0.05], [15, 0.07], [9, 0.10], [4, 0.14]] as const) {
    sheet.roundRect(5 - SHEET_MARGIN - spread, 11 - SHEET_MARGIN - spread,
      sheetWidth + spread * 2, sheetHeight + spread * 2, 6 + spread)
      .fill({ color: 0x1b0e06, alpha: opacity });
  }

  sheet.roundRect(-SHEET_MARGIN + 1, -SHEET_MARGIN + 4, sheetWidth, sheetHeight, 6)
    .fill(0x9e8057);
  sheet.roundRect(-SHEET_MARGIN, -SHEET_MARGIN, sheetWidth, sheetHeight, 6)
    .fill(0xead9b3)
    .stroke({ color: 0xf7e7c8, width: 2 });
  sheet.rect(-9, -9, mapWidth + 18, mapHeight + 18)
    .stroke({ color: 0x8d6b47, width: 1, alpha: 0.62 });
  sheet.rect(-2, -2, mapWidth + 4, mapHeight + 4).fill(0x6b503a);

  return sheet;
}

function drawWorld(
  container: Container,
  world: World,
  mapMode: MapMode,
  tileByCoord: Map<string, Tile>,
  language: Language,
) {
  const terrain = new Graphics();
  const ownership = new Graphics();
  const resources = new Graphics();
  const provinceBorders = new Graphics();
  const nationBorderGlow = new Graphics();
  const nationBorders = new Graphics();
  const cities = new Graphics();
  const cityLabels = new Container();
  const nationLabels = new Container();

  for (const tile of world.tiles) {
    const x = tile.x * TILE_SIZE;
    const y = tile.y * TILE_SIZE;
    terrain.rect(x, y, TILE_SIZE, TILE_SIZE).fill(terrainColors[tile.terrain]);

    if (tile.provinceId) {
      const province = world.provinceById.get(tile.provinceId);
      if (!province) {
        continue;
      }

      const nation = world.nationById.get(province.nationId);
      if (nation && mapMode === "political") {
        ownership
          .rect(x + 1, y + 1, TILE_SIZE - 2, TILE_SIZE - 2)
          .fill({ color: nation.numericColor, alpha: 0.48 });
      }
    }

    if (tile.resource && mapMode === "resources") {
      const radius = 4.4;
      const strokeWidth = 1.4;
      const strokeAlpha = 0.95;
      resources
        .circle(x + TILE_SIZE * 0.72, y + TILE_SIZE * 0.28, radius)
        .fill(resourceColors[tile.resource])
        .stroke({ color: 0xffffff, width: strokeWidth, alpha: strokeAlpha });
    }
  }

  drawDashedEdges(provinceBorders, world.provinceEdges, 0xe8f2dc, 0.95, 4, 3, 0.58);
  drawNationEdges(nationBorderGlow, world.nationEdges, world, 4.4, 0.84);
  drawSolidEdges(nationBorders, world.nationEdges, 0xf8fbf1, 1.65, 0.94);
  if (mapMode === "political") {
    drawCities(cities, cityLabels, world, language);
  }
  drawNationLabels(nationLabels, world, language);

  container.addChild(
    terrain,
    ownership,
    resources,
    provinceBorders,
    nationBorderGlow,
    nationBorders,
    cities,
    cityLabels,
    nationLabels,
  );
}

function syncRendererSize(app: Application, host: HTMLElement) {
  const width = Math.max(1, Math.floor(host.clientWidth));
  const height = Math.max(1, Math.floor(host.clientHeight));

  if (app.screen.width !== width || app.screen.height !== height) {
    app.renderer.resize(width, height);
  }

  app.stage.hitArea = app.screen;
}

function cityAtPoint(x: number, y: number, world: World) {
  let nearestCityId: string | undefined;
  let nearestDistance = Number.POSITIVE_INFINITY;

  for (const city of world.cities) {
    const cityX = city.x * TILE_SIZE + TILE_SIZE / 2;
    const cityY = city.y * TILE_SIZE + TILE_SIZE / 2;
    const hitRadius = city.isCapital ? 10 : 7;
    const cityDistance = distance(x, y, cityX, cityY);

    if (cityDistance <= hitRadius && cityDistance < nearestDistance) {
      nearestCityId = city.id;
      nearestDistance = cityDistance;
    }
  }

  return nearestCityId;
}

function drawCities(graphics: Graphics, labels: Container, world: World, language: Language) {
  for (const city of world.cities) {
    const nation = world.nationById.get(city.nationId);
    const x = city.x * TILE_SIZE + TILE_SIZE / 2;
    const y = city.y * TILE_SIZE + TILE_SIZE / 2;

    if (city.isCapital) {
      graphics
        .circle(x, y, 6.2)
        .fill({ color: 0xf8fbf1, alpha: 0.96 })
        .stroke({ color: nation?.numericColor ?? 0xf8fbf1, width: 2.8, alpha: 1 });
      graphics.circle(x, y, 2.2).fill(nation?.numericColor ?? 0x10161b);

      labels.addChild(createCityLabel(getLocalizedName(city, language), x + 7, y + 5, 11, 3));
      continue;
    }

    graphics
      .circle(x, y, 3.6)
      .fill({ color: 0xf8fbf1, alpha: 0.9 })
      .stroke({ color: nation?.numericColor ?? 0xf8fbf1, width: 1.8, alpha: 0.95 });
    labels.addChild(createCityLabel(getLocalizedName(city, language), x + 5, y - 12, 9, 2.4));
  }
}

function drawArmyGroups(
  graphics: Graphics,
  paths: Graphics,
  labels: Container,
  world: World,
  armyGroups: ArmyGroup[],
) {
  const groupsByProvince = new Map<string, ArmyGroup[]>();

  for (const group of armyGroups) {
    if (totalArmyGroupUnits(group) <= 0) {
      continue;
    }
    const provinceGroups = groupsByProvince.get(group.locationProvinceId) ?? [];
    provinceGroups.push(group);
    groupsByProvince.set(group.locationProvinceId, provinceGroups);
  }

  for (const group of armyGroups) {
    const province = world.provinceById.get(group.locationProvinceId);
    const nation = world.nationById.get(group.nationId);
    if (!province || !nation || group.pathProvinceIds.length === 0) {
      continue;
    }

    let lastX = province.centerX * TILE_SIZE;
    let lastY = province.centerY * TILE_SIZE;
    for (const pathProvinceId of group.pathProvinceIds.slice(0, 5)) {
      const pathProvince = world.provinceById.get(pathProvinceId);
      if (!pathProvince) {
        continue;
      }
      const nextX = pathProvince.centerX * TILE_SIZE;
      const nextY = pathProvince.centerY * TILE_SIZE;
      paths
        .moveTo(lastX, lastY)
        .lineTo(nextX, nextY)
        .stroke({ color: nation.numericColor, width: 1.25, alpha: 0.42 });
      lastX = nextX;
      lastY = nextY;
    }
  }

  for (const [provinceId, provinceGroups] of groupsByProvince) {
    const province = world.provinceById.get(provinceId);
    if (!province) {
      continue;
    }

    provinceGroups.forEach((group, index) => {
      const nation = world.nationById.get(group.nationId);
      const x = province.centerX * TILE_SIZE + (index % 3) * 9 - 9;
      const y = province.centerY * TILE_SIZE + Math.floor(index / 3) * 8 - 5;
      const color = nation?.numericColor ?? 0xf8fbf1;
      const radius = group.stance === "attack" ? 5.8 : 5;

      if (group.stance === "attack" || group.stance === "raid") {
        graphics
          .regularPoly(x, y, radius, 3, -Math.PI / 2)
          .fill({ color, alpha: 0.96 })
          .stroke({ color: 0xf8fbf1, width: 1.4, alpha: 0.94 });
      } else {
        graphics
          .circle(x, y, radius)
          .fill({ color, alpha: 0.95 })
          .stroke({ color: 0xf8fbf1, width: 1.4, alpha: 0.94 });
      }

      labels.addChild(createCityLabel(shortArmyLabel(totalArmyGroupUnits(group)), x + 5, y + 4, 8, 2));
    });
  }
}

function totalArmyGroupUnits(group: ArmyGroup) {
  return Object.values(group.units).reduce((sum, amount) => sum + amount, 0);
}

function shortArmyLabel(total: number) {
  if (total >= 1000) {
    return `${Math.round(total / 100) / 10}K`;
  }

  return String(total);
}

function createCityLabel(
  name: string,
  x: number,
  y: number,
  fontSize: number,
  strokeWidth: number,
) {
  const label = new Text({
    text: name,
    style: {
      fill: 0xf8fbf1,
      fontFamily: "Arial",
      fontSize,
      fontWeight: "700",
      stroke: { color: 0x10161b, width: strokeWidth },
    },
  });

  label.position.set(x, y);
  return label;
}

function drawNationEdges(
  graphics: Graphics,
  edges: MapEdge[],
  world: World,
  width: number,
  alpha: number,
) {
  for (const edge of edges) {
    const nation = edge.nationId ? world.nationById.get(edge.nationId) : undefined;
    graphics
      .moveTo(edge.x1 * TILE_SIZE, edge.y1 * TILE_SIZE)
      .lineTo(edge.x2 * TILE_SIZE, edge.y2 * TILE_SIZE)
      .stroke({ color: nation?.numericColor ?? 0xf8fbf1, width, alpha });
  }
}

function drawSolidEdges(
  graphics: Graphics,
  edges: MapEdge[],
  color: number,
  width: number,
  alpha: number,
) {
  for (const edge of edges) {
    graphics
      .moveTo(edge.x1 * TILE_SIZE, edge.y1 * TILE_SIZE)
      .lineTo(edge.x2 * TILE_SIZE, edge.y2 * TILE_SIZE)
      .stroke({ color, width, alpha });
  }
}

function drawDashedEdges(
  graphics: Graphics,
  edges: MapEdge[],
  color: number,
  width: number,
  dashLength: number,
  gapLength: number,
  alpha: number,
) {
  for (const edge of edges) {
    const x1 = edge.x1 * TILE_SIZE;
    const y1 = edge.y1 * TILE_SIZE;
    const x2 = edge.x2 * TILE_SIZE;
    const y2 = edge.y2 * TILE_SIZE;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const length = Math.hypot(dx, dy);
    const stepX = dx / length;
    const stepY = dy / length;

    for (let offset = 0; offset < length; offset += dashLength + gapLength) {
      const segmentEnd = Math.min(offset + dashLength, length);
      graphics
        .moveTo(x1 + stepX * offset, y1 + stepY * offset)
        .lineTo(x1 + stepX * segmentEnd, y1 + stepY * segmentEnd)
        .stroke({ color, width, alpha });
    }
  }
}

function drawSelectedProvince(
  graphics: Graphics,
  provinceId: string | undefined,
  tileByCoord: Map<string, Tile>,
) {
  if (!provinceId) {
    return;
  }

  for (const tile of tileByCoord.values()) {
    if (tile.provinceId !== provinceId) {
      continue;
    }

    const x = tile.x * TILE_SIZE;
    const y = tile.y * TILE_SIZE;
    graphics.rect(x, y, TILE_SIZE, TILE_SIZE).fill({ color: 0xffffff, alpha: 0.2 });

    const neighbors = [
      { dx: 0, dy: -1, edge: { x1: tile.x, y1: tile.y, x2: tile.x + 1, y2: tile.y } },
      { dx: 1, dy: 0, edge: { x1: tile.x + 1, y1: tile.y, x2: tile.x + 1, y2: tile.y + 1 } },
      { dx: 0, dy: 1, edge: { x1: tile.x, y1: tile.y + 1, x2: tile.x + 1, y2: tile.y + 1 } },
      { dx: -1, dy: 0, edge: { x1: tile.x, y1: tile.y, x2: tile.x, y2: tile.y + 1 } },
    ];

    for (const neighbor of neighbors) {
      const adjacent = tileByCoord.get(`${tile.x + neighbor.dx},${tile.y + neighbor.dy}`);
      if (adjacent?.provinceId !== provinceId) {
        graphics
          .moveTo(neighbor.edge.x1 * TILE_SIZE, neighbor.edge.y1 * TILE_SIZE)
          .lineTo(neighbor.edge.x2 * TILE_SIZE, neighbor.edge.y2 * TILE_SIZE)
          .stroke({ color: 0xffffff, width: 2.6, alpha: 0.96 });
      }
    }
  }
}

function drawNationLabels(container: Container, world: World, language: Language) {
  for (const nation of world.nations) {
    if (isNationDefeated(world, nation.id)) {
      continue;
    }

    const capitalCity = nation.capitalCityId ? world.cityById.get(nation.capitalCityId) : undefined;
    const capitalProvince = world.provinceById.get(nation.capitalProvinceId);
    const x = capitalCity?.x ?? capitalProvince?.centerX;
    const y = capitalCity?.y ?? capitalProvince?.centerY;
    if (x === undefined || y === undefined) {
      continue;
    }

    const label = new Text({
      text: getLocalizedName(nation, language),
      style: {
        fill: 0xf8fbf1,
        fontFamily: "Arial",
        fontSize: 15,
        fontWeight: "700",
        stroke: { color: 0x10161b, width: 4 },
      },
    });

    label.position.set(x * TILE_SIZE + TILE_SIZE * 0.7, y * TILE_SIZE - TILE_SIZE * 0.9);
    container.addChild(label);
  }
}

function drawSelectedCity(graphics: Graphics, cityId: string | undefined, world: World) {
  if (!cityId) {
    return;
  }

  const city = world.cityById.get(cityId);
  if (!city) {
    return;
  }

  const x = city.x * TILE_SIZE + TILE_SIZE / 2;
  const y = city.y * TILE_SIZE + TILE_SIZE / 2;

  graphics
    .circle(x, y, city.isCapital ? 10.5 : 8)
    .stroke({ color: 0xffffff, width: 2.4, alpha: 0.98 });
}

function getOverviewScale(app: Application, desk: DeskBounds) {
  const { width, height } = app.screen;
  const deskFit = Math.min(width, height) / desk.size * 0.965;
  const mapFit = Math.min(width / (desk.mapWidth + SHEET_MARGIN * 2), height / (desk.mapHeight + SHEET_MARGIN * 2));
  // Leave room for the desk instruments on phones while preserving readability in wide, short windows.
  const mapShare = height < 320 ? (width < 500 ? 0.66 : 0.9) : 0.71;
  return clamp(Math.max(deskFit, mapFit * mapShare), MIN_SCALE, 1.15);
}

function getMinimumCameraScale(app: Application, desk: DeskBounds) {
  return Math.max(MIN_SCALE, getOverviewScale(app, desk) * 0.86);
}

function centerWorld(app: Application, viewport: Container, desk: DeskBounds) {
  const scale = getOverviewScale(app, desk);
  viewport.scale.set(scale);
  viewport.position.set(
    (app.screen.width - desk.mapWidth * scale) / 2,
    (app.screen.height - desk.mapHeight * scale) / 2,
  );

  return scale;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function distance(x1: number, y1: number, x2: number, y2: number) {
  return Math.hypot(x2 - x1, y2 - y1);
}
