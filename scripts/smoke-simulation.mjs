#!/usr/bin/env node

import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { createServer } from "vite";

const defaultMonths = 600;
const defaultSeed = "observer-world-001";
const fieldEventKinds = new Set(["army_group_created", "army_group_moved", "battle_fought"]);
const importantEventKinds = [
  "war_declared",
  "battle_fought",
  "province_occupied",
  "city_lost",
  "city_developed",
  "war_ended",
  "truce_signed",
  "alliance_signed",
  "vassalage_signed",
  "army_group_created",
  "army_group_moved",
  "army_group_ordered",
  "recruitment_completed",
  "military_disbanded",
  "military_upkeep_shortage",
  "military_supply_shortage",
];

const args = parseArgs(process.argv.slice(2));
const monthsToRun = positiveInteger(args.months, defaultMonths);
const seedList = args.seeds?.split(",").map((seed) => seed.trim()).filter(Boolean);
const seeds = seedList?.length ? [...new Set(seedList)] : [args.seed];

const server = await createServer({
  appType: "custom",
  configFile: "vite.config.ts",
  logLevel: "error",
  optimizeDeps: { noDiscovery: true, include: [] },
  server: {
    hmr: false,
    middlewareMode: true,
    ws: false,
  },
});

try {
  const [
    { buildDemoWorld },
    { advanceSimulationTurn, createInitialSimulationState },
    { getNationWarSummary },
    { calculateNationCityEconomy },
    { loadGame, saveGame },
    { calculateNationMonthlyIncome, settleNationEconomy },
    { getWorldGeography },
    { advanceSpyNetwork },
  ] = await Promise.all([
    server.ssrLoadModule("/src/world/buildDemoWorld.ts"),
    server.ssrLoadModule("/src/world/turnSimulation.ts"),
    server.ssrLoadModule("/src/world/war.ts"),
    server.ssrLoadModule("/src/world/cityEconomy.ts"),
    server.ssrLoadModule("/src/world/savedGame.ts"),
    server.ssrLoadModule("/src/world/settlement.ts"),
    server.ssrLoadModule("/src/world/worldGeography.ts"),
    server.ssrLoadModule("/src/world/spies.ts"),
  ]);

  await verifyWarTargetSelection(buildDemoWorld, createInitialSimulationState, advanceSimulationTurn);
  await verifyPeaceAndWithdrawal(buildDemoWorld(), createInitialSimulationState, advanceSimulationTurn, getWorldGeography);
  await verifyAlliance(buildDemoWorld(), createInitialSimulationState, advanceSimulationTurn);
  await verifyConstruction(buildDemoWorld(), createInitialSimulationState, advanceSimulationTurn, calculateNationMonthlyIncome);
  verifySpyReassignment(buildDemoWorld(), createInitialSimulationState, advanceSpyNetwork);
  for (const seed of seeds) {
    const world = buildDemoWorld(seed);
    const northernNations = getNorthernNations(world, 3);
    const missingResources = findMissingNationResources(world);
    if (missingResources.length > 0) {
      throw new Error(`种子 ${world.seed} 的国家资源保底失败：${missingResources.join("；")}`);
    }
    const allEvents = [];
    let simulation = createInitialSimulationState(world);
    allEvents.push(...simulation.events);

    for (let month = 1; month <= monthsToRun; month += 1) {
      const actionOrder = [];
      const expectedOrder = world.nations
        .filter((nation) => world.cities.some((city) => city.nationId === nation.id))
        .map((nation) => nation.id);
      const next = await advanceSimulationTurn(world, simulation, async ({ nationId }) => {
        actionOrder.push(nationId);
      });
      if (actionOrder.join(",") !== expectedOrder.join(",") || next.elapsedMonths !== month) {
        throw new Error(`种子 ${world.seed} 的第 ${month} 回合未按国家顺序完整执行`);
      }
      const monthlyEvents = next.events.filter((event) => event.month === month);
      verifyVassalContracts(next.diplomacy.vassalContracts, world.seed, month);
      verifyDefeatedNationCleanup(world, next, monthlyEvents);
      allEvents.push(...monthlyEvents);
      simulation = next;
    }

    const report = buildReport({
      allEvents,
      calculateNationCityEconomy,
      getNationWarSummary,
      monthsToRun,
      northernNations,
      simulation,
      world,
    });

    printReport(report);
    if (report.failures.length > 0) process.exitCode = 1;
    await verifySaveRoundTrip({ world, simulation }, advanceSimulationTurn, loadGame, saveGame);
    await verifyTribute(buildDemoWorld(seed), createInitialSimulationState, settleNationEconomy, advanceSimulationTurn);
  }
} finally {
  await server.close();
}

async function verifySaveRoundTrip(game, advanceTurn, load, save) {
  let savedJson = null;
  const storage = {
    getItem: () => savedJson,
    setItem: (_key, value) => { savedJson = value; },
  };
  assert.equal(load(storage), undefined);
  save(storage, game);
  const snapshot = savedJson;
  const restored = load(storage);
  assert.equal(restored.world.cityById.get(restored.world.cities[0].id), restored.world.cities[0]);
  assert.equal(restored.world.provinceById.get(restored.world.provinces[0].id), restored.world.provinces[0]);
  assert.equal(restored.world.nationById.get(restored.world.nations[0].id), restored.world.nations[0]);
  save(storage, restored);
  assert.equal(savedJson, snapshot);

  const originalSimulation = await advanceTurn(game.world, game.simulation);
  const restoredSimulation = await advanceTurn(restored.world, restored.simulation);
  save(storage, { world: game.world, simulation: originalSimulation });
  const originalNextTurn = savedJson;
  save(storage, { world: restored.world, simulation: restoredSimulation });
  assert.ok(isDeepStrictEqual(JSON.parse(savedJson), JSON.parse(originalNextTurn)),
    `Reloading ${game.world.seed} changed the outcome of turn ${restoredSimulation.elapsedMonths}`);

  savedJson = '{"version":999}';
  assert.throws(() => load(storage), /Invalid game snapshot/);
  console.log("Save round-trip and deterministic next turn: PASS");
}

async function verifyTribute(world, createState, settle, advanceTurn) {
  const state = createState(world);
  const [vassal, overlord] = world.nations;
  const contract = {
    id: "smoke-tribute", vassalNationId: vassal.id, overlordNationId: overlord.id,
    signedAtMonth: 0, goldTributeRate: 0.12, resourceTributeRate: 0.08,
  };
  const diplomacy = { ...state.diplomacy, vassalContracts: [contract] };
  const untaxed = settle(world, state.nationStockpiles, 1);
  const taxed = settle(world, state.nationStockpiles, 1, diplomacy);
  assert.equal(taxed.tributePayments.length, 1);
  const [payment] = taxed.tributePayments;
  assert.ok(payment.gold > 0);
  assert.equal(untaxed.stockpiles[vassal.id].gold - taxed.stockpiles[vassal.id].gold, payment.gold);
  assert.equal(taxed.stockpiles[overlord.id].gold - untaxed.stockpiles[overlord.id].gold, payment.gold);
  for (const [resource, amount] of Object.entries(payment.resources)) {
    assert.equal(untaxed.stockpiles[vassal.id].resources[resource] - taxed.stockpiles[vassal.id].resources[resource], amount);
    assert.equal(taxed.stockpiles[overlord.id].resources[resource] - untaxed.stockpiles[overlord.id].resources[resource], amount);
  }
  const atWar = {
    ...diplomacy, wars: [{ id: "smoke-war", attackerNationId: overlord.id, defenderNationId: vassal.id, startedAtMonth: 0 }],
  };
  assert.deepEqual(settle(world, state.nationStockpiles, 1, atWar), untaxed);
  const next = await advanceTurn(world, { ...state, diplomacy });
  assert.deepEqual(next.tributePayments, taxed.tributePayments);
  console.log("Monthly tribute, balanced transfers, and wartime suspension: PASS");
}

async function verifyWarTargetSelection(buildWorld, createState, advanceTurn) {
  function createScenario(morale) {
    const world = buildWorld();
    const state = createState(world);
    const [nation, blocked, fallback] = ["Lumen Kingdom", "Horizon Assembly", "Verdant Commonwealth"].map((name) =>
      world.nations.find((candidate) => candidate.name === name).id,
    );
    const army = state.military[nation];
    const relations = Object.fromEntries(Object.entries(state.nationRelations).map(([key, relation]) => {
      const attitude = key === pairKey(nation, blocked) ? -50 : key === pairKey(nation, fallback) ? 0 : 30;
      return [key, { ...relation, attitude }];
    }));
    const reinforce = (units) => Object.fromEntries(Object.entries(units).map(([type, count]) => [type, count * 10]));
    const cityGarrisons = Object.fromEntries(Object.entries(army.cityGarrisons).map(([id, units]) => [id, reinforce(units)]));
    const military = { ...state.military, [nation]: { ...army, morale, units: reinforce(army.units), cityGarrisons } };
    const diplomacy = {
      ...state.diplomacy,
      truces: [{ id: "smoke-truce", nationAId: nation, nationBId: blocked, signedAtMonth: 0, expiresAtMonth: 12 }],
    };
    return { world, state: { ...state, elapsedMonths: 5, diplomacy, military, nationRelations: relations }, nation, fallback };
  }

  const ready = createScenario(1);
  const next = await advanceTurn(ready.world, ready.state);
  const policy = next.nationPolicies[ready.nation];
  assert.equal(policy.diplomacy.policy, "declare_war");
  assert.equal(policy.diplomacy.targetNationId, ready.fallback);
  assert.equal(policy.expansion.targetNationId, ready.fallback);
  assert.ok(next.events.some((event) => event.kind === "war_declared" &&
    event.nationIds[0] === ready.nation && event.nationIds[1] === ready.fallback));

  const demoralized = createScenario(0.25);
  const later = await advanceTurn(demoralized.world, demoralized.state);
  assert.notEqual(later.nationPolicies[demoralized.nation].diplomacy.policy, "declare_war");
  console.log("War target fallback under a truce and morale gate: PASS");
}

async function verifyPeaceAndWithdrawal(world, createState, advanceTurn, getGeography) {
  const state = createState(world);
  const [attacker, defender] = ["Lumen Kingdom", "Horizon Assembly"].map((name) =>
    world.nations.find((nation) => nation.name === name).id,
  );
  const { provinceAdjacency } = getGeography(world);
  const front = world.provinces.find((province) => province.nationId === attacker &&
    [...(provinceAdjacency.get(province.id) ?? [])].some((id) => world.provinceById.get(id)?.nationId === defender));
  const opposite = [...provinceAdjacency.get(front.id)].find((id) => world.provinceById.get(id)?.nationId === defender);
  const war = { id: "smoke-stalled-war", attackerNationId: attacker, defenderNationId: defender, startedAtMonth: 0, lastBattleMonth: 2 };
  const beforeOffer = { ...state, elapsedMonths: 17, diplomacy: { ...state.diplomacy, wars: [war] } };
  const offerTurn = await advanceTurn(world, beforeOffer);
  const offer = offerTurn.diplomacy.proposals.find((proposal) => proposal.type === "peace" &&
    pairKey(proposal.fromNationId, proposal.toNationId) === pairKey(attacker, defender));
  assert.ok(offer, "The stalled war should trigger a peace offer");
  assert.equal(offerTurn.nationPolicies[offer.fromNationId].diplomacy.policy, "seek_peace");

  const army = offerTurn.military[attacker];
  army.armyGroups.push({
    id: "smoke-stale-attack-order", nationId: attacker, stance: "attack",
    locationProvinceId: front.id, destinationProvinceId: opposite, objectiveProvinceId: opposite,
    pathProvinceIds: [opposite], movementProgress: 10, createdAtMonth: 18, updatedAtMonth: 18,
    units: { militia: 50, infantry: 0, lightCavalry: 0, heavyCavalry: 0 },
  });
  army.units.militia += 50;
  const signed = await advanceTurn(world, offerTurn);
  const truce = signed.diplomacy.truces.find(({ nationAId, nationBId }) => pairKey(nationAId, nationBId) === pairKey(attacker, defender));
  assert.ok(truce && truce.expiresAtMonth > signed.elapsedMonths);
  assert.ok(!signed.diplomacy.wars.some((entry) => entry.id === war.id));
  assert.ok(signed.events.some((event) => event.kind === "truce_signed" && event.month === 19));
  const cancelled = signed.military[attacker].armyGroups.find((group) => group.id === "smoke-stale-attack-order");
  assert.equal(cancelled.locationProvinceId, front.id);
  assert.deepEqual(cancelled.pathProvinceIds, []);
  console.log("AI peace offer, signed truce, and stale attack cancellation: PASS");
}

async function verifyAlliance(world, createState, advanceTurn) {
  const state = createState(world);
  const [first, second] = world.nations;
  const targetPair = pairKey(first.id, second.id);
  state.nationRelations = Object.fromEntries(Object.entries(state.nationRelations).map(([key, relation]) =>
    [key, { ...relation, attitude: key === targetPair ? 70 : 30 }],
  ));
  let next = await advanceTurn(world, { ...state, elapsedMonths: 5 });
  const proposal = next.diplomacy.proposals.find((item) => item.type === "alliance");
  assert.ok(proposal, "Friendly nations should propose an alliance at policy review");
  assert.equal(pairKey(proposal.fromNationId, proposal.toNationId), targetPair);
  next = await advanceTurn(world, next);
  assert.ok(next.diplomacy.alliances.some(({ nationAId, nationBId }) => pairKey(nationAId, nationBId) === targetPair));
  assert.ok(next.events.some((event) => event.kind === "alliance_signed" && event.month === 7));
  while (next.elapsedMonths < 12) next = await advanceTurn(world, next);
  assert.ok(!next.diplomacy.proposals.some((item) => item.type === "alliance" && pairKey(item.fromNationId, item.toNationId) === targetPair));
  console.log("AI alliance proposal, acceptance, and duplicate prevention: PASS");
}

async function verifyConstruction(world, createState, advanceTurn, getIncome) {
  let state = createState(world);
  const [nation] = world.nations;
  const city = world.cities.filter((candidate) => candidate.nationId === nation.id).sort((a, b) => a.level - b.level || a.population - b.population)[0];
  const { level, population } = city;
  state.nationPolicies[nation.id] = { ...state.nationPolicies[nation.id], economy: { policy: "construction", label: "Construction", rationale: "Smoke test" } };
  const reserves = { grain: 2000, timber: 2000, iron: 2000, coal: 2000, oil: 2000 };
  const monthlyTimber = getIncome(world, nation.id).resources.timber ?? 0;
  assert.ok(monthlyTimber < 90 + level * 46);
  state.nationStockpiles[nation.id] = { gold: 4000, resources: { ...reserves, timber: 0 } };
  state = await advanceTurn(world, state);
  assert.equal(city.level, level);
  assert.equal(city.population, population);
  assert.ok(state.nationStockpiles[nation.id].resources.timber > 0, "An unaffordable upgrade should leave timber after normal army upkeep");

  state.nationStockpiles[nation.id] = { gold: 4000, resources: { ...reserves } };
  const next = await advanceTurn(world, state);
  assert.equal(city.level, level + 1);
  assert.ok(city.population > population);
  assert.ok(next.nationStockpiles[nation.id].resources.timber <= reserves.timber + monthlyTimber - (90 + level * 46));
  assert.ok(next.events.some((event) => event.kind === "city_developed" && event.nationIds[0] === nation.id && event.month === 2));
  console.log("AI construction preserves materials and pays for a real city upgrade: PASS");
}

function verifySpyReassignment(world, createState, advanceSpies) {
  const state = createState(world);
  const operation = state.spies.operations.find((entry) => entry.spyId === `${entry.ownerNationId}-spy-1`);
  const spareTarget = world.nations.find((nation) => nation.id !== operation.ownerNationId && nation.id !== operation.targetNationId);
  const existing = { id: "retained", policy: operation.policy, targetNationId: operation.targetNationId, secondaryTargetNationId: operation.secondaryTargetNationId };
  const added = { id: "new", policy: "gather_intelligence", targetNationId: spareTarget.id };
  const policies = { [operation.ownerNationId]: { ...state.nationPolicies[operation.ownerNationId], decidedAtMonth: 6, spyMissions: [added, existing] } };
  const result = advanceSpies(state.spies, policies, state.nationRelations, world, 6);
  const assignments = result.spyNetwork.operations.filter((entry) => entry.ownerNationId === operation.ownerNationId);
  assert.equal(assignments.length, 2);
  assert.equal(new Set(assignments.map((entry) => entry.spyId)).size, 2);
  assert.ok(assignments.some((entry) => entry.id === operation.id && entry.expiresAtMonth === 12));
  assert.ok(result.spyNetwork.operations.every((entry) => entry.status !== "expired"));
  console.log("Spy mission reshuffle preserves active assignments and frees expired slots: PASS");
}

function verifyDefeatedNationCleanup(world, state, events) {
  for (const event of events) {
    if (event.kind !== "nation_defeated") continue;
    const [, defeated] = event.nationIds;
    assert.ok(!world.cities.some((city) => city.nationId === defeated));
    assert.equal(state.nationStockpiles[defeated].gold, 0);
    assert.ok(Object.values(state.nationStockpiles[defeated].resources).every((amount) => amount === 0));
    assert.ok(!state.military[defeated].armyGroups.length && !state.military[defeated].recruitmentQueue.length);
    assert.ok(!state.diplomacy.alliances.some((treaty) => [treaty.nationAId, treaty.nationBId].includes(defeated)));
    assert.ok(!state.diplomacy.vassalContracts.some((treaty) => [treaty.overlordNationId, treaty.vassalNationId].includes(defeated)));
    assert.ok(!state.spies.operations.some((entry) => [entry.ownerNationId, entry.targetNationId, entry.secondaryTargetNationId].includes(defeated)));
  }
}

function verifyVassalContracts(contracts, seed, month) {
  const overlordByVassal = new Map(contracts.map(({ vassalNationId, overlordNationId }) => [vassalNationId, overlordNationId]));
  assert.equal(overlordByVassal.size, contracts.length, `${seed} month ${month}: a vassal has multiple overlords`);
  for (const vassal of overlordByVassal.keys()) {
    const visited = new Set([vassal]);
    let overlord = overlordByVassal.get(vassal);
    while (overlord !== undefined) {
      assert.ok(!visited.has(overlord), `${seed} month ${month}: circular vassalage`);
      visited.add(overlord);
      overlord = overlordByVassal.get(overlord);
    }
  }
}

function buildReport({
  allEvents,
  calculateNationCityEconomy,
  getNationWarSummary,
  monthsToRun,
  northernNations,
  simulation,
  world,
}) {
  const eventCounts = countEvents(allEvents);
  const failures = [];
  const warnings = [];
  const lastActivityMonth = lastMonthOf(allEvents, [
    "army_group_created",
    "army_group_moved",
    "army_group_ordered",
    "battle_fought",
    "military_disbanded",
    "province_occupied",
    "recruitment_completed",
    "war_declared",
  ]);
  const warPairs = collectWarPairs(allEvents);
  const positiveWarRelations = [...warPairs]
    .map((key) => {
      const relation = simulation.nationRelations[key];
      return relation ? { key, relation } : undefined;
    })
    .filter((entry) => entry && entry.relation.attitude > 0);
  const stuckWars = simulation.diplomacy.wars.filter((war) =>
    monthsToRun - (war.lastBattleMonth ?? war.startedAtMonth) > 180,
  );
  const resourceOverflow = world.nations
    .map((nation) => {
      const stockpile = simulation.nationStockpiles[nation.id];
      const maxResource = Math.max(0, ...Object.values(stockpile?.resources ?? {}));
      return {
        gold: Math.round(stockpile?.gold ?? 0),
        maxResource: Math.round(maxResource),
        nation,
      };
    })
    .filter(({ gold, maxResource }) => gold > 100_000 || maxResource > 120_000);
  const armyOverflow = world.nations
    .map((nation) => {
      const summary = getNationWarSummary(
        simulation.diplomacy,
        simulation.military,
        world,
        nation.id,
      );
      const economy = calculateNationCityEconomy(nation.id, world);
      const softCap = Math.max(500, Math.round((economy.army / 28) * 2.6));
      return {
        nation,
        softCap,
        soldiers: summary.totalSoldiers,
      };
    })
    .filter(({ soldiers, softCap }) => soldiers > softCap);
  const defeatedResidue = world.nations
    .map((nation) => {
      const cities = world.cities.filter((city) => city.nationId === nation.id);
      if (cities.length > 0) return undefined;
      const provinces = world.provinces.filter((province) => province.nationId === nation.id).length;
      const summary = getNationWarSummary(simulation.diplomacy, simulation.military, world, nation.id);
      const stockpile = simulation.nationStockpiles[nation.id];
      return {
        activeWars: summary.activeWars.length,
        gold: Math.round(stockpile?.gold ?? 0),
        nation,
        provinces,
        soldiers: summary.totalSoldiers,
      };
    })
    .filter((entry) => entry && (entry.provinces > 0 || entry.soldiers > 0 || entry.gold > 0 || entry.activeWars > 0));
  const northernMilitaryEvents = countEventsForNations(allEvents, northernNations.map((nation) => nation.id), [
    "war_declared",
    "battle_fought",
    "province_occupied",
    "city_lost",
    "army_group_created",
    "army_group_moved",
  ]);
  const northernParticipation = northernNations.map((nation) => {
    const fieldEvents = allEvents.filter((event) => fieldEventKinds.has(event.kind) && event.nationIds.includes(nation.id));
    return { name: nation.name, count: fieldEvents.length, firstMonth: fieldEvents[0]?.month };
  });

  if ((eventCounts.war_declared ?? 0) <= 0) {
    failures.push("No wars were declared during the simulation.");
  }
  if ((eventCounts.battle_fought ?? 0) <= 0) {
    failures.push("No battles were fought during the simulation.");
  }
  if ((eventCounts.army_group_moved ?? 0) <= 0) {
    failures.push("No army group movement was recorded.");
  }
  if (lastActivityMonth < monthsToRun - 120) {
    failures.push(`No major military or recruitment activity after month ${lastActivityMonth}.`);
  }
  if (positiveWarRelations.length > 0) {
    failures.push(
      `War pair relations ended positive: ${positiveWarRelations
        .map(({ relation }) => `${nationName(world, relation.nationAId)} / ${nationName(world, relation.nationBId)} = ${relation.attitude}`)
        .join("; ")}`,
    );
  }
  if (stuckWars.length > 0) {
    failures.push(
      `Wars stuck for over 180 months without battle: ${stuckWars
        .map((war) => `${nationName(world, war.attackerNationId)} vs ${nationName(world, war.defenderNationId)}`)
        .join("; ")}`,
    );
  }
  if (resourceOverflow.length > 0) {
    failures.push(
      `Resource overflow: ${resourceOverflow
        .map(({ gold, maxResource, nation }) => `${nation.name} gold=${gold}, maxResource=${maxResource}`)
        .join("; ")}`,
    );
  }
  if (armyOverflow.length > 0) {
    failures.push(
      `Army overflow: ${armyOverflow
        .map(({ nation, soldiers, softCap }) => `${nation.name} soldiers=${soldiers}, softCap=${softCap}`)
        .join("; ")}`,
    );
  }
  if (defeatedResidue.length > 0) {
    failures.push(
      `Defeated nation residue: ${defeatedResidue
        .map(({ activeWars, gold, nation, provinces, soldiers }) =>
          `${nation.name} provinces=${provinces}, soldiers=${soldiers}, gold=${gold}, activeWars=${activeWars}`,
        )
        .join("; ")}`,
    );
  }

  if ((eventCounts.military_disbanded ?? 0) <= 0) {
    warnings.push("No military disband events occurred. This can be OK, but the disband path was not exercised.");
  }
  const inactiveNorthernNations = northernParticipation.filter(({ count }) => count === 0).map(({ name }) => name);
  if (inactiveNorthernNations.length > 0) {
    const diagnostic = `Northern nations without deployment, movement, or battle: ${inactiveNorthernNations.join(", ")}.`;
    if (world.seed === defaultSeed && monthsToRun >= defaultMonths) failures.push(diagnostic);
    else warnings.push(diagnostic);
  }

  return {
    eventCounts,
    failures,
    finalWars: simulation.diplomacy.wars.length,
    lastActivityMonth,
    monthsToRun,
    nationSummaries: world.nations.map((nation) => {
      const summary = getNationWarSummary(
        simulation.diplomacy,
        simulation.military,
        world,
        nation.id,
      );
      const stockpile = simulation.nationStockpiles[nation.id];

      return {
        activeWars: summary.activeWars.length,
        gold: Math.round(stockpile?.gold ?? 0),
        name: nation.name,
        soldiers: summary.totalSoldiers,
      };
    }),
    northernParticipation,
    northernMilitaryEvents,
    seed: world.seed,
    warnings,
  };
}

function printReport(report) {
  console.log(`Simulation smoke test: ${report.seed} · ${report.monthsToRun} months`);
  console.log("");
  console.log("Important events:");
  for (const kind of importantEventKinds) {
    console.log(`- ${kind}: ${report.eventCounts[kind] ?? 0}`);
  }
  console.log("");
  console.log(`Last major activity month: ${report.lastActivityMonth}`);
  console.log(`Active wars at end: ${report.finalWars}`);
  console.log(`Northern military events: ${report.northernMilitaryEvents}`);
  for (const { name, count, firstMonth } of report.northernParticipation) {
    console.log(`- ${name}: ${count} field events${firstMonth === undefined ? "" : ` (first in month ${firstMonth})`}`);
  }
  console.log("");
  console.log("Final nations:");
  for (const nation of report.nationSummaries) {
    console.log(`- ${nation.name}: soldiers=${nation.soldiers}, gold=${nation.gold}, activeWars=${nation.activeWars}`);
  }

  if (report.warnings.length > 0) {
    console.log("");
    console.log("Warnings:");
    for (const warning of report.warnings) {
      console.log(`- ${warning}`);
    }
  }

  console.log("");
  if (report.failures.length > 0) {
    console.log("FAILED:");
    for (const failure of report.failures) {
      console.log(`- ${failure}`);
    }
    return;
  }

  console.log("PASS");
}

function countEvents(events) {
  return events.reduce((counts, event) => {
    counts[event.kind] = (counts[event.kind] ?? 0) + 1;
    return counts;
  }, {});
}

function lastMonthOf(events, kinds) {
  const kindSet = new Set(kinds);
  return events.reduce((lastMonth, event) =>
    kindSet.has(event.kind) ? Math.max(lastMonth, event.month) : lastMonth, 0);
}

function collectWarPairs(events) {
  return new Set(
    events
      .filter((event) => event.kind === "war_declared" && event.nationIds.length >= 2)
      .map((event) => pairKey(event.nationIds[0], event.nationIds[1])),
  );
}

function countEventsForNations(events, nationIds, kinds) {
  const nationSet = new Set(nationIds);
  const kindSet = new Set(kinds);
  return events.filter((event) =>
    kindSet.has(event.kind) && event.nationIds.some((nationId) => nationSet.has(nationId)),
  ).length;
}

function getNorthernNations(world, count) {
  return [...world.nations]
    .map((nation) => {
      const capital = nation.capitalCityId ? world.cityById.get(nation.capitalCityId) : undefined;
      const province = world.provinceById.get(nation.capitalProvinceId);
      return {
        nation,
        y: capital?.y ?? province?.centerY ?? Number.POSITIVE_INFINITY,
      };
    })
    .sort((a, b) => a.y - b.y)
    .slice(0, count)
    .map(({ nation }) => nation);
}

function nationName(world, nationId) {
  return world.nationById.get(nationId)?.name ?? nationId;
}

function pairKey(nationAId, nationBId) {
  return [nationAId, nationBId].sort().join("__");
}

function findMissingNationResources(world) {
  const resourceTypes = ["grain", "timber", "iron", "coal", "oil"];
  return world.nations.flatMap((nation) => {
    const provinceIds = new Set(world.provinces.filter((province) => province.nationId === nation.id).map((province) => province.id));
    const resources = new Set(world.tiles.filter((tile) => tile.provinceId && provinceIds.has(tile.provinceId)).map((tile) => tile.resource).filter(Boolean));
    return resourceTypes.filter((resource) => !resources.has(resource)).map((resource) => `${nation.name}缺少${resource}`);
  });
}

function parseArgs(rawArgs) {
  const parsed = {};
  for (let index = 0; index < rawArgs.length; index += 1) {
    const arg = rawArgs[index];
    if (!arg.startsWith("--")) {
      continue;
    }

    const [rawKey, inlineValue] = arg.slice(2).split("=");
    parsed[rawKey] = inlineValue ?? rawArgs[index + 1];
    if (inlineValue === undefined) {
      index += 1;
    }
  }
  return parsed;
}

function positiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}
