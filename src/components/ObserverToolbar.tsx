import { type MapMode } from "./WorldMap";

const mapModes: { id: MapMode; label: string }[] = [
  { id: "political", label: "Political" },
  { id: "terrain", label: "Terrain" },
  { id: "resources", label: "Resources" },
];

export const speedOptions = [1, 2, 5] as const;
export type SimulationSpeed = (typeof speedOptions)[number];

type ObserverToolbarProps = {
  worldTime: string;
  activeNations: number;
  activeWars: number;
  isRunning: boolean;
  isBusy: boolean;
  mapMode: MapMode;
  speed: SimulationSpeed;
  status: string;
  onToggleRunning: () => void;
  onNextTurn: () => void;
  onChangeSpeed: (speed: SimulationSpeed) => void;
  onChangeMapMode: (mode: MapMode) => void;
  onSave: () => void;
  onMenu: () => void;
};

export function ObserverToolbar({
  worldTime, activeNations, activeWars, isRunning, isBusy, mapMode, speed, status,
  onToggleRunning, onNextTurn, onChangeSpeed, onChangeMapMode, onSave, onMenu,
}: ObserverToolbarProps) {
  return (
    <header className="observerToolbar">
      <div className="observerTime">
        <span>World Time</span>
        <strong>{worldTime}</strong>
      </div>
      <div className="observerIndicators">
        <span><b>{activeNations}</b> <span>Surviving Nations</span></span>
        <span><b>{activeWars}</b> <span>Active Wars</span></span>
      </div>
      <div className="observerPlayback" role="group" aria-label="Simulation controls">
        <button className="observerPlay" aria-pressed={isRunning} onClick={onToggleRunning} type="button">
          <span aria-hidden="true">{isRunning ? "Ⅱ" : "▶"}</span> {isRunning ? "Pause" : "Play"}
        </button>
        <button disabled={isBusy || isRunning} onClick={onNextTurn} type="button">Next Turn</button>
        <select aria-label="Simulation speed" value={speed} onChange={(event) => onChangeSpeed(Number(event.target.value) as SimulationSpeed)}>
          {speedOptions.map((option) => <option key={option} value={option}>{option}×</option>)}
        </select>
      </div>
      <div className="observerMapModes" role="group" aria-label="Map mode">
        {mapModes.map(({ id, label }) => (
          <button aria-pressed={mapMode === id} key={id} onClick={() => onChangeMapMode(id)} type="button">{label}</button>
        ))}
      </div>
      <div className="observerSession">
        <button disabled={isBusy} onClick={onSave} type="button">Save Game</button>
        <button disabled={isBusy} onClick={onMenu} type="button">Main Menu</button>
      </div>
      {status && <p className="observerStatus" role="status">{status}</p>}
    </header>
  );
}
