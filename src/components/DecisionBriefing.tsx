import type { GameEvent, GameEventKind } from "../world/events";
import { getLocalizedName, localizeText, type Language } from "../world/localization";
import type { World } from "../world/types";

const outcomes: ReadonlyArray<{
  id: string;
  kinds: readonly GameEventKind[];
  en: string;
  zh: string;
}> = [
  { id: "war", kinds: ["war_declared"], en: "War declarations", zh: "宣战" },
  { id: "peace", kinds: ["truce_signed", "war_ended"], en: "Peace", zh: "停战" },
  { id: "diplomacy", kinds: ["alliance_signed", "alliance_dissolved", "vassalage_signed", "vassalage_broken"], en: "Treaties", zh: "外交条约" },
  { id: "construction", kinds: ["city_developed"], en: "Construction", zh: "城市建设" },
];

type DecisionBriefingProps = {
  events: readonly GameEvent[];
  language: Language;
  nationId?: string;
  onInspectNation: (nationId: string) => void;
  onOpenNationLog?: () => void;
  world: World;
};

/** 按观察范围显示各类最近的已结算事件；传入事件按回合倒序排列。 */
export function DecisionBriefing({ events, language, nationId, onInspectNation, onOpenNationLog, world }: DecisionBriefingProps) {
  const zh = language === "zh";
  const relevantEvents = nationId ? events.filter((event) => event.nationIds.includes(nationId)) : events;

  return (
    <section className="decisionBriefing" translate="no">
      <div className="decisionBriefingHeader">
        <h2>{zh ? "近期行动结果" : "Recent Outcomes"}</h2>
        {onOpenNationLog && (
          <button className="decisionLogLink" onClick={onOpenNationLog} type="button">
            {zh ? "国家日志" : "Nation log"} <span aria-hidden="true">↗</span>
          </button>
        )}
      </div>
      <ul className="decisionOutcomeList">
        {outcomes.map(({ id, kinds, en, zh: labelZh }) => {
          const event = relevantEvents.find(({ kind }) => kinds.includes(kind));
          const label = zh ? labelZh : en;

          return (
            <li className="decisionOutcome" key={id} data-track={id}>
              <div className="decisionOutcomeHeading">
                <h3>{label}</h3>
                {event && <span>{zh ? `第 ${event.month} 回合` : `Turn ${event.month}`}</span>}
              </div>
              {event ? (
                <>
                  <p>{localizeText(event.description, language, world)}</p>
                  <div className="decisionNationLinks">
                    {event.nationIds.filter((id) => id !== nationId).map((id) => {
                      const nation = world.nationById.get(id);
                      if (!nation) return null;
                      return (
                        <button key={id} type="button" onClick={() => onInspectNation(id)}>
                          <span aria-hidden="true" style={{ backgroundColor: nation.color }} />
                          {getLocalizedName(nation, language)}
                        </button>
                      );
                    })}
                  </div>
                </>
              ) : <p className="decisionOutcomeEmpty">{zh ? "暂无近期记录" : "No recent record"}</p>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
