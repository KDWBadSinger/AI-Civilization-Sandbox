export type GameEventKind =
  | "alliance_signed"
  | "alliance_dissolved"
  | "proposal_accepted"
  | "proposal_created"
  | "proposal_expired"
  | "proposal_rejected"
  | "truce_signed"
  | "war_declared"
  | "vassalage_signed"
  | "vassalage_broken"
  | "battle_fought"
  | "city_lost"
  | "city_developed"
  | "military_upkeep_shortage"
  | "military_supply_shortage"
  | "military_disbanded"
  | "nation_defeated"
  | "province_occupied"
  | "army_group_created"
  | "army_group_merged"
  | "army_group_moved"
  | "army_group_ordered"
  | "recruitment_completed"
  | "war_ended"
  | "spy_dispatched"
  | "intelligence_acquired"
  | "relations_improved"
  | "relations_damaged"
  | "relations_sowed_discord";

export type GameEvent = {
  id: string;
  month: number;
  kind: GameEventKind;
  title: string;
  description: string;
  nationIds: string[];
};

export const eventCategories = {
  military: "Military",
  diplomacy: "Diplomacy",
  economy: "Economy",
  intelligence: "Intelligence",
};

export type EventCategory = keyof typeof eventCategories;

const categoriesByKind: Record<GameEventKind, EventCategory> = {
  alliance_signed: "diplomacy", alliance_dissolved: "diplomacy", proposal_accepted: "diplomacy",
  proposal_created: "diplomacy", proposal_expired: "diplomacy", proposal_rejected: "diplomacy",
  truce_signed: "diplomacy", vassalage_signed: "diplomacy", vassalage_broken: "diplomacy",
  war_declared: "military", battle_fought: "military", city_lost: "military", military_disbanded: "military",
  nation_defeated: "military", province_occupied: "military", army_group_created: "military",
  army_group_merged: "military", army_group_moved: "military", army_group_ordered: "military",
  recruitment_completed: "military", war_ended: "military", city_developed: "economy",
  military_upkeep_shortage: "economy", military_supply_shortage: "economy",
  spy_dispatched: "intelligence", intelligence_acquired: "intelligence", relations_improved: "intelligence",
  relations_damaged: "intelligence", relations_sowed_discord: "intelligence",
};

export function getEventCategory(kind: GameEventKind): EventCategory {
  return categoriesByKind[kind];
}

export function sortEventsNewestFirst(events: GameEvent[]) {
  return [...events].sort((a, b) => b.month - a.month || b.id.localeCompare(a.id));
}

export function filterEventsForNation(events: GameEvent[], nationId: string, sinceMonth?: number) {
  return sortEventsNewestFirst(events).filter((event) =>
    event.nationIds.includes(nationId) && (sinceMonth === undefined || event.month >= sinceMonth),
  );
}
