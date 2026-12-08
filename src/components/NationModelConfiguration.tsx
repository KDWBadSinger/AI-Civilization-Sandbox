import { useMemo, useRef, useState } from "react";
import {
  buildDefaultNationModelConfig,
  loadNationModelConfigs,
  ModelConnectionError,
  saveNationModelConfigs,
  testNationModelConnection,
  type ModelConnectionErrorCode,
  type NationModelConfig,
  type NationModelConfigs,
} from "../world/modelConfig";
import { getLocalizedName, type Language } from "../world/localization";
import type { World } from "../world/types";

type ConnectionState =
  | { kind: "idle" }
  | { kind: "testing" }
  | { kind: "success" }
  | { kind: "error"; code: ModelConnectionErrorCode | "unknown" };

type NationModelConfigurationProps = {
  backLabel?: string;
  language: Language;
  onBack: () => void;
  world: World;
};

/** 配置并测试每个国家的外部模型连接。 */
export function NationModelConfiguration({
  backLabel = "Back to World",
  language,
  onBack,
  world,
}: NationModelConfigurationProps) {
  const [configs, setConfigs] = useState<NationModelConfigs>(() => loadNationModelConfigs(world));
  const [selectedNationId, setSelectedNationId] = useState(world.nations[0]?.id ?? "");
  const [isKeyVisible, setIsKeyVisible] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [saveState, setSaveState] = useState<"idle" | "saved" | "error">("idle");
  const [connectionState, setConnectionState] = useState<ConnectionState>({ kind: "idle" });
  const connectionRevision = useRef(0);
  const zh = language === "zh";
  const selectedNation = useMemo(
    () => world.nationById.get(selectedNationId),
    [selectedNationId, world.nationById],
  );
  const selectedConfig = configs[selectedNationId];

  const clearConnectionState = () => {
    connectionRevision.current += 1;
    setConnectionState({ kind: "idle" });
  };

  const updateSelectedConfig = <Key extends keyof NationModelConfig>(
    key: Key,
    value: NationModelConfig[Key],
  ) => {
    setConfigs((current) => ({
      ...current,
      [selectedNationId]: { ...current[selectedNationId], [key]: value },
    }));
    setIsDirty(true);
    setSaveState("idle");
    clearConnectionState();
  };

  const handleSelectNation = (nationId: string) => {
    setSelectedNationId(nationId);
    setIsKeyVisible(false);
    clearConnectionState();
  };

  const handleSave = () => {
    try {
      saveNationModelConfigs(configs);
      setIsDirty(false);
      setSaveState("saved");
    } catch {
      setSaveState("error");
    }
  };

  const handleRestore = () => {
    if (!selectedNation) return;
    setConfigs((current) => ({
      ...current,
      [selectedNation.id]: buildDefaultNationModelConfig(selectedNation),
    }));
    setIsDirty(true);
    setSaveState("idle");
    clearConnectionState();
  };

  const handleTestConnection = async () => {
    if (!selectedConfig || connectionState.kind === "testing") return;
    const revision = ++connectionRevision.current;
    setConnectionState({ kind: "testing" });
    try {
      await testNationModelConnection(selectedConfig);
      if (revision === connectionRevision.current) setConnectionState({ kind: "success" });
    } catch (error) {
      if (revision !== connectionRevision.current) return;
      setConnectionState({
        kind: "error",
        code: error instanceof ModelConnectionError ? error.code : "unknown",
      });
    }
  };

  if (!selectedNation || !selectedConfig) {
    return (
      <div className="modelConfigEmpty">
        <h1>No Nations Available</h1>
        <button className="secondaryControl" onClick={onBack} type="button">{backLabel}</button>
      </div>
    );
  }

  return (
    <div className="modelConfigPage">
      <header className="modelConfigTopbar">
        <div>
          <p className="eyebrow">AI Civilization Sandbox</p>
          <h1 translate="no">{zh ? "模型连接测试" : "Model Connection Test"}</h1>
          <p translate="no">{zh ? "游戏回合由内置规则 AI 决策。此处可以保存并测试各国的外部模型连接。" : "Built-in AI rules run each game turn. You can save and test external model connections here."}</p>
        </div>
        <div className="modelConfigTopbarActions">
          {isDirty && <span className="unsavedBadge">Unsaved changes</span>}
          <button className="secondaryControl" onClick={onBack} type="button">{backLabel}</button>
        </div>
      </header>

      <div className="modelConfigWorkspace">
        <nav className="modelConfigNationNav" aria-label="Nations">
          <div className="modelConfigNationNavTitle">
            <span>Nations</span>
            <strong>{world.nations.length}</strong>
          </div>
          <div className="modelConfigNationList">
            {world.nations.map((nation) => {
              const config = configs[nation.id];
              const hasModelName = Boolean(config?.model.trim());
              return (
                <button
                  className={selectedNationId === nation.id ? "active" : ""}
                  key={nation.id}
                  onClick={() => handleSelectNation(nation.id)}
                  type="button"
                >
                  <span className="nationColor" style={{ backgroundColor: nation.color }} />
                  <span>
                    <strong>{getLocalizedName(nation, language)}</strong>
                    <small translate="no">{hasModelName ? (zh ? "已填写模型" : "Model specified") : (zh ? "待填写模型" : "Model name needed")}</small>
                  </span>
                  <i className={hasModelName ? "configured" : ""} aria-hidden="true" />
                </button>
              );
            })}
          </div>
        </nav>

        <section className="modelConfigEditor">
          <div className="modelConfigNationHeader">
            <span style={{ backgroundColor: selectedNation.color }} />
            <div>
              <p>Selected Nation</p>
              <h2>{getLocalizedName(selectedNation, language)}</h2>
            </div>
          </div>

          <div className="modelConfigNotice">
            <strong>Browser-only configuration</strong>
            <p>API Keys are stored in this browser. Do not enter production credentials on a shared device.</p>
          </div>

          <div className="modelConfigForm">
            <label>
              <span>Provider Name</span>
              <input
                onChange={(event) => updateSelectedConfig("providerName", event.target.value)}
                placeholder="Example: OpenRouter, DeepSeek, Ollama"
                type="text"
                value={selectedConfig.providerName}
              />
            </label>
            <label>
              <span>API Endpoint</span>
              <input
                onChange={(event) => updateSelectedConfig("endpoint", event.target.value)}
                placeholder="https://provider.example/v1/chat/completions"
                spellCheck={false}
                type="url"
                value={selectedConfig.endpoint}
              />
              <small>Enter the complete OpenAI-compatible Chat Completions endpoint.</small>
            </label>
            <label>
              <span>Model Name</span>
              <input
                onChange={(event) => updateSelectedConfig("model", event.target.value)}
                placeholder="Example: provider/model-name"
                spellCheck={false}
                type="text"
                value={selectedConfig.model}
              />
            </label>
            <label>
              <span>API Key</span>
              <div className="apiKeyInput">
                <input
                  autoComplete="off"
                  onChange={(event) => updateSelectedConfig("apiKey", event.target.value)}
                  placeholder="Optional for local services"
                  spellCheck={false}
                  type={isKeyVisible ? "text" : "password"}
                  value={selectedConfig.apiKey}
                />
                <button onClick={() => setIsKeyVisible((visible) => !visible)} type="button">
                  {isKeyVisible ? "Hide" : "Show"}
                </button>
              </div>
            </label>
            <label className="personalityField">
              <span>Nation Personality Prompt</span>
              <textarea
                onChange={(event) => updateSelectedConfig("personalityPrompt", event.target.value)}
                placeholder="Describe this nation's values, ambitions, temperament, and strategic style."
                rows={9}
                value={selectedConfig.personalityPrompt}
              />
              <small translate="no">{zh ? "测试连接时会将这段内容作为系统提示词发送。" : "The connection test sends this prompt as the system message."}</small>
            </label>
          </div>

          <div className="modelConfigFooter">
            <div className="modelConfigStatus" aria-live="polite">
              {connectionState.kind === "testing" && <span>Testing connection...</span>}
              {connectionState.kind === "success" && <span className="success">Connection successful.</span>}
              {connectionState.kind === "error" && <span className="error">{connectionErrorLabel(connectionState.code)}</span>}
              {saveState === "saved" && <span className="success">Configuration saved locally.</span>}
              {saveState === "error" && <span className="error">Unable to save configuration in this browser.</span>}
            </div>
            <div className="modelConfigActions">
              <button className="ghostControl" onClick={handleRestore} type="button">Restore Nation Defaults</button>
              <button
                className="secondaryControl"
                disabled={connectionState.kind === "testing"}
                onClick={() => void handleTestConnection()}
                type="button"
              >
                {connectionState.kind === "testing" ? "Testing..." : "Test Connection"}
              </button>
              <button className="primaryControl" onClick={handleSave} type="button">Save Configuration</button>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}

function connectionErrorLabel(code: ModelConnectionErrorCode | "unknown"): string {
  const labels: Record<ModelConnectionErrorCode | "unknown", string> = {
    invalid_endpoint: "Enter a valid HTTP or HTTPS API endpoint.",
    missing_model: "Enter a model name before testing the connection.",
    request_rejected: "The model service rejected the request. Check the model name and API Key.",
    request_timeout: "Connection timed out. Check the API endpoint and network.",
    network_error: "Unable to reach the model service. Check the endpoint, network, and CORS settings.",
    unknown: "Connection test failed unexpectedly.",
  };
  return labels[code];
}
