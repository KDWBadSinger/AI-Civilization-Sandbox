import { calculateNationCityEconomy, maximumCityLevel } from "./cityEconomy";
import {
  allianceAcceptanceAttitude, canDeclareWar, canProposeAlliance, canProposePeace, canProposeVassalage,
  getAdjacentNationIds, getPeaceMotivation, wouldAcceptVassalage, type DiplomacyState, type PeaceMotivation,
} from "./diplomacy";
import { resourceTypes } from "./economy";
import { isNationActive } from "./nationStatus";
import { getNationRelationsFor, otherNationId, type NationRelations } from "./relationships";
import { calculateNationMonthlyIncome, type NationStockpiles } from "./settlement";
import type { Resource, World } from "./types";
import { calculateMilitaryPower, type MilitaryState } from "./war";

export const policyDecisionIntervalMonths = 6;

export type ExpansionPolicy = "none" | "control_city" | "control_resource" | "decisive_battle";
export type EconomyPolicy = "construction" | "recovery" | "army_building";
export type DiplomacyPolicy =
  | "none"
  | "declare_war"
  | "demand_vassalage"
  | "seek_alliance"
  | "seek_peace"
  | "seek_vassalage"
  | "surrender";
export type SpyMissionPolicy =
  | "damage_relations"
  | "gather_intelligence"
  | "improve_relations"
  | "sow_discord";

export type PolicyDirection<TPolicy extends string> = {
  policy: TPolicy;
  label: string;
  rationale: string;
  targetNationId?: string;
  targetResource?: Resource;
};

export type SpyMissionIntent = PolicyDirection<SpyMissionPolicy> & {
  id: string;
  secondaryTargetNationId?: string;
};

export type NationPolicyState = {
  expansion: PolicyDirection<ExpansionPolicy>;
  economy: PolicyDirection<EconomyPolicy>;
  diplomacy: PolicyDirection<DiplomacyPolicy>;
  spyMissions: SpyMissionIntent[];
  decidedAtMonth: number;
  nextDecisionMonth: number;
};

export type NationPolicies = Record<string, NationPolicyState>;

type PolicyContext = { diplomacy: DiplomacyState; military: MilitaryState };
type WarTarget = { nationId: string; hostile: boolean };

const minimumOffensiveMorale = 0.55;
const hostileBorderAttitude = -10;
const opportunisticBorderAttitude = 12;
const minimumHostilePowerRatio = 1;
const minimumOpportunisticPowerRatio = 1.3;

const peaceRationales: Record<PeaceMotivation, string> = {
  exhaustion: "The army is exhausted and needs time to recover.",
  stalemate: "The campaign has stalled and further fighting offers little gain.",
  consolidation: "A truce would secure the gains made in this war.",
};

const expansionLabels: Record<ExpansionPolicy, string> = {
  control_city: "Control Cities",
  control_resource: "Control Resources",
  decisive_battle: "Decisive Battle",
  none: "No Expansion",
};

const economyLabels: Record<EconomyPolicy, string> = {
  army_building: "Army Building",
  construction: "Construction",
  recovery: "Recovery",
};

const diplomacyLabels: Record<DiplomacyPolicy, string> = {
  declare_war: "Declare War",
  demand_vassalage: "Demand Vassalage",
  none: "No Diplomatic Move",
  seek_alliance: "Seek Alliance",
  seek_peace: "Seek Peace",
  seek_vassalage: "Seek Vassalage",
  surrender: "Surrender",
};

const spyMissionLabels: Record<SpyMissionPolicy, string> = {
  damage_relations: "Damage Relations",
  gather_intelligence: "Gather Intelligence",
  improve_relations: "Improve Relations",
  sow_discord: "Sow Discord",
};

export function buildInitialNationPolicies(
  world: World,
  relations: NationRelations,
  stockpiles: NationStockpiles,
  currentMonth: number,
  context: PolicyContext,
): NationPolicies {
  return Object.fromEntries(
    world.nations.map((nation) => [
      nation.id,
      decideNationPolicy(world, relations, stockpiles, nation.id, currentMonth, context),
    ]),
  );
}

export function advanceNationPolicies(
  world: World,
  relations: NationRelations,
  stockpiles: NationStockpiles,
  currentPolicies: NationPolicies,
  toMonth: number,
  context: PolicyContext,
): NationPolicies {
  let changed = false;
  const nextPolicies = { ...currentPolicies };

  for (const nation of world.nations) {
    if (!isNationActive(world, nation.id)) {
      continue;
    }

    const currentPolicy = currentPolicies[nation.id];
    if (currentPolicy && toMonth < currentPolicy.nextDecisionMonth) {
      continue;
    }

    nextPolicies[nation.id] = decideNationPolicy(world, relations, stockpiles, nation.id, toMonth, context);
    changed = true;
  }

  return changed ? nextPolicies : currentPolicies;
}

function decideNationPolicy(
  world: World,
  relations: NationRelations,
  stockpiles: NationStockpiles,
  nationId: string,
  currentMonth: number,
  context: PolicyContext,
): NationPolicyState {
  const profile = buildNationPolicyProfile(world, relations, stockpiles, nationId);
  const war = context.diplomacy.wars.find(({ attackerNationId, defenderNationId }) =>
    attackerNationId === nationId || defenderNationId === nationId,
  );
  const wartimeOpponent = war && (war.attackerNationId === nationId ? war.defenderNationId : war.attackerNationId);
  const warTarget = war ? undefined : chooseWarTarget(profile, context, currentMonth);
  const diplomacy = choosePeacePolicy(nationId, context, currentMonth) ?? decideDiplomacy(profile, world, context, warTarget);

  return {
    expansion: decideExpansion(profile, wartimeOpponent ?? warTarget?.nationId),
    economy: decideEconomy(profile),
    diplomacy,
    spyMissions: decideSpyMissions(profile),
    decidedAtMonth: currentMonth,
    nextDecisionMonth: currentMonth + policyDecisionIntervalMonths,
  };
}

function buildNationPolicyProfile(
  world: World,
  relations: NationRelations,
  stockpiles: NationStockpiles,
  nationId: string,
) {
  const provinces = world.provinces.filter((province) => province.nationId === nationId);
  const cities = world.cities.filter((city) => city.nationId === nationId);
  const economy = calculateNationCityEconomy(nationId, world);
  const income = calculateNationMonthlyIncome(world, nationId);
  const stockpile = stockpiles[nationId] ?? { gold: 0, resources: {} };
  const relationList = getNationRelationsFor(relations, nationId).filter((relation) =>
    isNationActive(world, otherNationId(relation, nationId)),
  );
  const adjacentNationIds = getAdjacentNationIds(world, nationId);
  const adjacentRelations = relationList.filter((relation) =>
    adjacentNationIds.has(otherNationId(relation, nationId)),
  );
  const hostileRelations = relationList.filter((relation) => relation.attitude <= -25);
  const worstRelation = relationList[0];
  const bestRelation = [...relationList].sort((a, b) => b.attitude - a.attitude)[0];
  const resourceDiversity = resourceTypes.filter((resource) => (income.resources[resource] ?? 0) > 0).length;
  const lowestResource = [...resourceTypes].sort(
    (a, b) => (stockpile.resources[a] ?? 0) + (income.resources[a] ?? 0) * 6 -
      ((stockpile.resources[b] ?? 0) + (income.resources[b] ?? 0) * 6),
  )[0];
  const armyPerThousand = economy.population > 0 ? economy.army / (economy.population / 1000) : 0;
  const strength = economy.army + economy.monthlyGold * 18 + economy.population / 18 + stockpile.gold / 2;

  return {
    armyPerThousand,
    bestRelation,
    adjacentRelations,
    cities,
    economy,
    hostileRelations,
    income,
    lowestResource,
    nationId,
    provinces,
    relationList,
    resourceDiversity,
    stockpile,
    strength,
    worstRelation,
  };
}

function decideExpansion(profile: ReturnType<typeof buildNationPolicyProfile>, targetNationId?: string): PolicyDirection<ExpansionPolicy> {
  if (!targetNationId) {
    return {
      policy: "none",
      label: expansionLabels.none,
      rationale: "No eligible border rival or insufficient military readiness.",
    };
  }

  if (profile.resourceDiversity < 4) {
    return {
      policy: "control_resource",
      label: expansionLabels.control_resource,
      rationale: `Resource diversity is ${profile.resourceDiversity}/5, so expansion favors missing supplies.`,
      targetNationId,
      targetResource: profile.lowestResource,
    };
  }

  if (profile.cities.length < Math.max(3, Math.floor(profile.provinces.length / 7))) {
    return {
      policy: "control_city",
      label: expansionLabels.control_city,
      rationale: "Urban control is low compared with territorial size.",
      targetNationId,
    };
  }

  return {
    policy: "decisive_battle",
    label: expansionLabels.decisive_battle,
    rationale: "Military plans focus on a single rival.",
    targetNationId,
  };
}

function decideEconomy(profile: ReturnType<typeof buildNationPolicyProfile>): PolicyDirection<EconomyPolicy> {
  if (profile.stockpile.gold < profile.income.gold * 2 || profile.resourceDiversity <= 2) {
    return {
      policy: "recovery",
      label: economyLabels.recovery,
      rationale: "Reserves are thin, so the economy is conserving gold and resources.",
    };
  }

  if (profile.armyPerThousand < 26 || profile.hostileRelations.length >= 2) {
    return {
      policy: "army_building",
      label: economyLabels.army_building,
      rationale: `Army density is ${profile.armyPerThousand.toFixed(1)} per 1K population.`,
    };
  }

  return {
    policy: "construction",
    label: economyLabels.construction,
    rationale: profile.cities.some((city) => city.level < maximumCityLevel)
      ? "City upgrades take priority while there is room to develop."
      : "Urban investment now favors population growth.",
  };
}

/** 按接壤关系、条约、实际兵力和士气选择可以开战的对手。 */
function chooseWarTarget(profile: ReturnType<typeof buildNationPolicyProfile>, context: PolicyContext, month: number): WarTarget | undefined {
  const { nationId } = profile;
  const ownPower = calculateMilitaryPower(context.military, nationId);
  if (ownPower <= 0 || (context.military[nationId]?.morale ?? 0) < minimumOffensiveMorale) return undefined;

  for (const relation of profile.adjacentRelations) {
    if (relation.attitude > opportunisticBorderAttitude) break;
    const rivalId = otherNationId(relation, nationId);
    if (!canDeclareWar(context.diplomacy, nationId, rivalId, month)) continue;

    const hostile = relation.attitude <= hostileBorderAttitude;
    const minimumRatio = hostile ? minimumHostilePowerRatio : minimumOpportunisticPowerRatio;
    if (ownPower >= calculateMilitaryPower(context.military, rivalId) * minimumRatio) {
      return { nationId: rivalId, hostile };
    }
  }
}

function choosePeacePolicy(nationId: string, { diplomacy, military }: PolicyContext, month: number): PolicyDirection<DiplomacyPolicy> | undefined {
  for (const war of diplomacy.wars) {
    if (war.attackerNationId !== nationId && war.defenderNationId !== nationId) continue;
    const opponentId = war.attackerNationId === nationId ? war.defenderNationId : war.attackerNationId;
    if (!canProposePeace(diplomacy, nationId, opponentId)) continue;

    const motivation = getPeaceMotivation(war, military, nationId, month);
    if (motivation && getPeaceMotivation(war, military, opponentId, month)) {
      return {
        policy: "seek_peace",
        label: diplomacyLabels.seek_peace,
        rationale: peaceRationales[motivation],
        targetNationId: opponentId,
      };
    }
  }
}

function decideDiplomacy(
  profile: ReturnType<typeof buildNationPolicyProfile>,
  world: World,
  { diplomacy, military }: PolicyContext,
  warTarget?: WarTarget,
): PolicyDirection<DiplomacyPolicy> {
  if (warTarget) {
    return {
      policy: "declare_war",
      label: diplomacyLabels.declare_war,
      rationale: warTarget.hostile
        ? "Current military strength is sufficient to challenge a hostile neighbor."
        : "Military strength favors expansion against a neutral border rival.",
      targetNationId: warTarget.nationId,
    };
  }

  const eligiblePartners = profile.relationList.filter((relation) => relation.attitude >= 35);
  eligiblePartners.reverse();
  if ((profile.worstRelation?.attitude ?? 0) <= -70 && profile.armyPerThousand < 12) {
    const ownPower = calculateMilitaryPower(military, profile.nationId);
    const protector = eligiblePartners.find((relation) => {
      const partnerId = otherNationId(relation, profile.nationId);
      return calculateMilitaryPower(military, partnerId) > ownPower &&
        canProposeVassalage(diplomacy, profile.nationId, partnerId) &&
        wouldAcceptVassalage(world, profile.nationId, partnerId, relation.attitude, "offer");
    });
    if (protector) {
      return {
        policy: "seek_vassalage",
        label: diplomacyLabels.seek_vassalage,
        rationale: "A stronger friendly nation can offer protection from hostile rivals.",
        targetNationId: otherNationId(protector, profile.nationId),
      };
    }
  }

  const alliancePartner = eligiblePartners.find((relation) => relation.attitude >= allianceAcceptanceAttitude &&
    canProposeAlliance(diplomacy, profile.nationId, otherNationId(relation, profile.nationId)),
  );
  if (alliancePartner) {
    return {
      policy: "seek_alliance",
      label: diplomacyLabels.seek_alliance,
      rationale: "A friendly partner is available for future mutual defense.",
      targetNationId: otherNationId(alliancePartner, profile.nationId),
    };
  }

  const vassalTarget = profile.relationList.find((relation) => {
    if (relation.attitude > -35) return false;
    const rivalId = otherNationId(relation, profile.nationId);
    return canProposeVassalage(diplomacy, rivalId, profile.nationId) &&
      wouldAcceptVassalage(world, rivalId, profile.nationId, relation.attitude, "demand");
  });
  if (vassalTarget && profile.strength > 9000) {
    return {
      policy: "demand_vassalage",
      label: diplomacyLabels.demand_vassalage,
      rationale: "The nation is strong enough to pressure a weaker rival.",
      targetNationId: otherNationId(vassalTarget, profile.nationId),
    };
  }

  return {
    policy: "none",
    label: diplomacyLabels.none,
    rationale: "No diplomatic action has a strong enough advantage yet.",
  };
}

function decideSpyMissions(profile: ReturnType<typeof buildNationPolicyProfile>): SpyMissionIntent[] {
  const missions: SpyMissionIntent[] = [];
  const addMission = (mission: Omit<SpyMissionIntent, "id">) => {
    if (missions.length >= 3) {
      return;
    }

    missions.push({
      ...mission,
      id: `${profile.nationId}-spy-${missions.length}`,
    });
  };

  if (profile.worstRelation && profile.worstRelation.attitude < 25) {
    addMission({
      policy: "gather_intelligence",
      label: spyMissionLabels.gather_intelligence,
      rationale: profile.worstRelation.attitude <= -35
        ? "The most hostile nation should be watched first."
        : "The least trusted neighbor should be watched before policy changes.",
      targetNationId: otherNationId(profile.worstRelation, profile.nationId),
    });
  }

  if (profile.hostileRelations.length >= 2) {
    addMission({
      policy: "sow_discord",
      label: spyMissionLabels.sow_discord,
      rationale: "Multiple hostile neighbors make rivalry manipulation valuable.",
      targetNationId: otherNationId(profile.hostileRelations[0], profile.nationId),
      secondaryTargetNationId: otherNationId(profile.hostileRelations[1], profile.nationId),
    });
  }

  if (profile.bestRelation && profile.bestRelation.attitude >= 20 && profile.bestRelation.attitude < 60) {
    addMission({
      policy: "improve_relations",
      label: spyMissionLabels.improve_relations,
      rationale: "A promising partner can be nudged toward closer cooperation.",
      targetNationId: otherNationId(profile.bestRelation, profile.nationId),
    });
  }

  const merelyWaryRelation = profile.relationList.find(
    (relation) => relation.attitude > -35 && relation.attitude <= -15,
  );
  if (merelyWaryRelation) {
    addMission({
      policy: "damage_relations",
      label: spyMissionLabels.damage_relations,
      rationale: "A wary rival can be contained by worsening its external relations.",
      targetNationId: otherNationId(merelyWaryRelation, profile.nationId),
    });
  }

  return missions;
}
