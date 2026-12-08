import { calculateNationCityEconomy, getProvinceResourceOutput } from "./cityEconomy";
import { areNationsAtWar, type DiplomacyState } from "./diplomacy";
import { resourceTypes, type ResourceTotals } from "./economy";
import { isNationActive } from "./nationStatus";
import type { Resource, World } from "./types";

export type NationStockpile = {
  gold: number;
  resources: ResourceTotals;
};

export type NationStockpiles = Record<string, NationStockpile>;

export type NationMonthlyIncome = {
  gold: number;
  resources: ResourceTotals;
};

export type TributePayment = NationMonthlyIncome & {
  contractId: string;
  vassalNationId: string;
  overlordNationId: string;
};

export function buildInitialNationStockpiles(world: World): NationStockpiles {
  return Object.fromEntries(
    world.nations.map((nation) => [
      nation.id,
      {
        gold: 0,
        resources: emptyResources(),
      },
    ]),
  );
}

export function calculateNationMonthlyIncome(world: World, nationId: string): NationMonthlyIncome {
  const resources = emptyResources();

  for (const province of world.provinces) {
    if (province.nationId !== nationId) continue;
    const output = getProvinceResourceOutput(world, province.id)?.resources;
    if (!output) continue;
    for (const resource of resourceTypes) {
      resources[resource] += output[resource] ?? 0;
    }
  }

  return {
    gold: calculateNationCityEconomy(nationId, world).monthlyGold,
    resources,
  };
}

export function settleNationStockpiles(
  world: World,
  currentStockpiles: NationStockpiles,
  months: number,
): NationStockpiles {
  return settleNationEconomy(world, currentStockpiles, months).stockpiles;
}

/** 按月度产出结算库存和朝贡。收到的贡赋不会计入下一笔贡赋的计费基数。 */
export function settleNationEconomy(
  world: World,
  currentStockpiles: NationStockpiles,
  months: number,
  diplomacy?: DiplomacyState,
): { stockpiles: NationStockpiles; tributePayments: TributePayment[] } {
  const incomes = new Map<string, NationMonthlyIncome>();
  const stockpiles: NationStockpiles = Object.fromEntries(
    world.nations.map((nation) => {
      const current = currentStockpiles[nation.id] ?? {
        gold: 0,
        resources: emptyResources(),
      };
      if (!isNationActive(world, nation.id)) {
        return [nation.id, { gold: 0, resources: emptyResources() }];
      }

      const income = calculateNationMonthlyIncome(world, nation.id);
      incomes.set(nation.id, income);

      return [
        nation.id,
        {
          gold: current.gold + income.gold * months,
          resources: addResourceTotals(current.resources, income.resources, months),
        },
      ];
    }),
  );

  const tributePayments: TributePayment[] = [];
  if (!diplomacy) return { stockpiles, tributePayments };

  for (const contract of diplomacy.vassalContracts) {
    const { id, vassalNationId, overlordNationId } = contract;
    const income = incomes.get(vassalNationId);
    if (!income || !incomes.has(overlordNationId) || vassalNationId === overlordNationId) continue;
    if (areNationsAtWar(diplomacy, vassalNationId, overlordNationId)) continue;

    const payer = stockpiles[vassalNationId];
    const recipient = stockpiles[overlordNationId];
    const gold = Math.min(payer.gold, Math.floor(income.gold * contract.goldTributeRate * months));
    const resources: ResourceTotals = {};
    payer.gold -= gold;
    recipient.gold += gold;
    for (const resource of resourceTypes) {
      const amount = Math.min(payer.resources[resource] ?? 0,
        Math.floor((income.resources[resource] ?? 0) * contract.resourceTributeRate * months));
      if (amount <= 0) continue;
      resources[resource] = amount;
      payer.resources[resource] = (payer.resources[resource] ?? 0) - amount;
      recipient.resources[resource] = (recipient.resources[resource] ?? 0) + amount;
    }
    if (gold > 0 || Object.keys(resources).length > 0) {
      tributePayments.push({ contractId: id, vassalNationId, overlordNationId, gold, resources });
    }
  }
  return { stockpiles, tributePayments };
}

function addResourceTotals(
  current: ResourceTotals,
  monthlyIncome: ResourceTotals,
  months: number,
) {
  return Object.fromEntries(
    resourceTypes.map((resource) => [
      resource,
      (current[resource] ?? 0) + (monthlyIncome[resource] ?? 0) * months,
    ]),
  ) as ResourceTotals;
}

function emptyResources() {
  return Object.fromEntries(resourceTypes.map((resource) => [resource, 0])) as Record<Resource, number>;
}
