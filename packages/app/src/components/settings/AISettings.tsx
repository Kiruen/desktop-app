import { OllamaStatus } from "./OllamaStatus";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { useSettingsStore } from "@/stores/settings-store";
import { getAIEndpointRequestPreview, testAIEndpoint } from "@app/core/ai";
import { getPlatformService } from "@app/core/services";
import type { AIEndpoint, AIProviderType } from "@app/core/types";
import {
  PROVIDER_CONFIGS,
  getDefaultBaseUrl,
  providerRequiresApiKey,
  providerSupportsExactRequestUrl,
} from "@app/core/utils";
import { AlertCircle, Check, CheckCircle2, Copy, Loader2, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { ConfigTransfer } from "./ConfigTransfer";

function createEndpointId(): string {
  return `ep-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

function useProviderOptions(): { value: AIProviderType; label: string }[] {
  const { t } = useTranslation();
  return useMemo(
    () => [
      { value: "openai", label: "OpenAI" },
      { value: "chatgpt", label: "ChatGPT 计划额度" },
      { value: "atlascloud", label: "Atlas Cloud" },
      { value: "anthropic", label: "Anthropic" },
      { value: "google", label: "Google Gemini" },
      { value: "deepseek", label: "DeepSeek" },
      { value: "ollama", label: "Ollama" },
      { value: "lmstudio", label: "LM Studio" },
      { value: "openrouter", label: "OpenRouter" },
      { value: "siliconflow", label: "SiliconFlow" },
      { value: "moonshot", label: "Moonshot (Kimi)" },
      { value: "zhipu", label: t("settings.ai_provider_zhipu") },
      { value: "aliyun", label: t("settings.ai_provider_aliyun") },
      { value: "custom", label: t("settings.ai_provider_custom") },
    ],
    [t],
  );
}

function ChatGPTPlanConnection({ onConnected }: { onConnected?: () => Promise<void> | void }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<{ connected: boolean; email?: string | null } | null>(null);
  const [busy, setBusy] = useState(false);

  const refreshStatus = useCallback(async () => {
    const getStatus = getPlatformService().getChatGPTConnectionStatus;
    if (!getStatus) {
      setStatus({ connected: false });
      return;
    }
    setStatus(await getStatus());
  }, []);

  useEffect(() => {
    void refreshStatus().catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      toast.error(message);
    });
  }, [refreshStatus]);

  const handleConnect = useCallback(async () => {
    const signIn = getPlatformService().signInChatGPT;
    if (!signIn) {
      toast.error(t("settings.chatgptDesktopOnly", "ChatGPT 计划额度连接仅在桌面版提供。"));
      return;
    }
    setBusy(true);
    try {
      await signIn();
      await refreshStatus();
      await onConnected?.();
      toast.success(t("settings.chatgptConnected", "ChatGPT 计划额度已连接"));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }, [onConnected, refreshStatus, t]);

  const handleDisconnect = useCallback(async () => {
    const disconnect = getPlatformService().disconnectChatGPT;
    if (!disconnect) return;
    setBusy(true);
    try {
      await disconnect();
      await refreshStatus();
      toast.success(t("settings.chatgptDisconnected", "已断开 ChatGPT 连接"));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }, [refreshStatus, t]);

  return (
    <div className="space-y-2 rounded-md border border-border/60 bg-background/60 p-3">
      <div className="text-xs font-medium text-foreground">
        {status?.connected
          ? t("settings.chatgptConnectedAs", "已连接 ChatGPT 计划额度")
          : t("settings.chatgptConnectTitle", "连接 ChatGPT 计划额度")}
        {status?.email ? <span className="ml-1 text-muted-foreground">· {status.email}</span> : null}
      </div>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        {t(
          "settings.chatgptPlanUsageHint",
          "在系统浏览器中授权后，Reader 会通过官方 Responses API 使用该账号的 ChatGPT 计划额度。不会使用 Platform API key 余额。",
        )}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" className="h-7 text-xs" onClick={() => void handleConnect()} disabled={busy}>
          {busy ? <Loader2 className="mr-1.5 h-3 w-3 animate-spin" /> : null}
          {status?.connected
            ? t("settings.chatgptReconnect", "重新授权")
            : t("settings.chatgptSignIn", "使用 ChatGPT 登录")}
        </Button>
        {status?.connected && (
          <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={() => void handleDisconnect()} disabled={busy}>
            {t("settings.chatgptDisconnect", "断开连接")}
          </Button>
        )}
      </div>
    </div>
  );
}

/** Searchable model list with filter input */
function ModelSearchableList({
  models,
  activeModel,
  isEndpointActive,
  onSelect,
  onRemove,
}: {
  models: string[];
  activeModel?: string;
  isEndpointActive: boolean;
  onSelect: (model: string) => void;
  onRemove: (model: string) => void;
}) {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  const filtered = search.trim()
    ? models.filter((m) => m.toLowerCase().includes(search.toLowerCase()))
    : models;
  const currentActive = isEndpointActive ? activeModel : undefined;

  return (
    <div className="space-y-1.5">
      {currentActive && models.includes(currentActive) && (
        <div className="flex items-center gap-1.5 text-xs">
          <span className="text-muted-foreground">{t("settings.ai_currentLabel")}:</span>
          <span className="text-primary font-medium">{currentActive}</span>
        </div>
      )}
      <input
        type="text"
        className="w-full h-7 px-2.5 text-xs border rounded-md bg-background text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
        placeholder={t("settings.ai_searchModels")}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      <div className="max-h-36 overflow-y-auto border rounded-md bg-background">
        {filtered.length === 0 ? (
          <div className="px-3 py-2 text-xs text-muted-foreground text-center">
            {t("settings.ai_noMatchingResults")}
          </div>
        ) : (
          filtered.map((m) => {
            const isActive = m === currentActive;
            return (
              <div
                key={m}
                className={`flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs border-b last:border-b-0 cursor-pointer transition-colors ${
                  isActive
                    ? "bg-amber-500/12 border-l-2 border-l-amber-500 hover:bg-amber-500/15"
                    : "hover:bg-muted/50"
                }`}
                onClick={() => onSelect(m)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelect(m);
                  }
                }}
                role="button"
                aria-pressed={isActive}
                tabIndex={0}
              >
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  {isActive ? (
                    <Check className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                  ) : (
                    <span className="h-3.5 w-3.5 shrink-0 rounded-full border border-muted-foreground/40" />
                  )}
                  <span
                    className={`truncate ${isActive ? "font-semibold text-foreground" : "text-foreground/85"}`}
                  >
                    {m}
                  </span>
                  {isActive && (
                    <span className="shrink-0 rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">
                      {t("settings.ai_inUse", "当前使用")}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  aria-label={t("common.remove", "移除")}
                  className="ml-1 text-muted-foreground hover:text-destructive transition-colors shrink-0"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemove(m);
                  }}
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })
        )}
      </div>
      <div className="text-[10px] text-muted-foreground">
        {t("settings.ai_totalModels", { count: models.length })}
      </div>
    </div>
  );
}

function EndpointCard({
  endpoint,
  isActive,
  isExpanded,
  activeModel,
  onUpdate,
  onRemove,
  onFetchModels,
  onSetActive,
  onSetActiveModel,
  onToggleExpand,
}: {
  endpoint: AIEndpoint;
  isActive: boolean;
  isExpanded: boolean;
  activeModel?: string;
  onUpdate: (id: string, updates: Partial<AIEndpoint>) => void;
  onRemove: (id: string) => void;
  onFetchModels: (id: string) => Promise<void> | void;
  onSetActive: (id: string) => void;
  onSetActiveModel: (model: string) => void;
  onToggleExpand: () => void;
}) {
  const { t } = useTranslation();
  const PROVIDER_OPTIONS = useProviderOptions();
  const [newModelName, setNewModelName] = useState("");
  const [testModel, setTestModel] = useState("__auto__");
  const [testState, setTestState] = useState<"idle" | "testing" | "success" | "error">("idle");
  const [testMessage, setTestMessage] = useState("");

  useEffect(() => {
    if (testModel !== "__auto__" && !endpoint.models.includes(testModel)) {
      setTestModel("__auto__");
    }
  }, [endpoint.models, testModel]);

  const requestPreview = useMemo(
    () => getAIEndpointRequestPreview(endpoint, testModel === "__auto__" ? undefined : testModel),
    [endpoint, testModel],
  );
  const supportsExactRequestUrl = providerSupportsExactRequestUrl(endpoint.provider);
  const exactRequestUrlEnabled = supportsExactRequestUrl && !!endpoint.useExactRequestUrl;

  const handleCopyRequestPreview = useCallback(async () => {
    if (!requestPreview) return;
    try {
      await getPlatformService().copyToClipboard(requestPreview);
      toast.success(t("notes.copiedToClipboard"));
    } catch (error) {
      const message = error instanceof Error ? error.message : t("common.failed", "失败");
      toast.error(message);
    }
  }, [requestPreview, t]);

  const handleAddModel = useCallback(() => {
    const name = newModelName.trim();
    if (!name || endpoint.models.includes(name)) return;
    onUpdate(endpoint.id, { models: [...endpoint.models, name] });
    setNewModelName("");
  }, [newModelName, endpoint.id, endpoint.models, onUpdate]);

  const handleRemoveModel = useCallback(
    (model: string) => {
      onUpdate(endpoint.id, {
        models: endpoint.models.filter((m) => m !== model),
      });
    },
    [endpoint.id, endpoint.models, onUpdate],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        handleAddModel();
      }
    },
    [handleAddModel],
  );

  const handleTestEndpoint = useCallback(async () => {
    setTestState("testing");
    setTestMessage("");
    try {
      const result = await testAIEndpoint(endpoint, {
        model: testModel === "__auto__" ? (isActive ? activeModel : undefined) : testModel,
      });
      setTestState("success");
      setTestMessage(
        result.testedModel
          ? t("settings.ai_testSuccessWithModel", { model: result.testedModel })
          : result.modelCount && result.modelCount > 0
            ? t("settings.ai_testSuccessWithModels", { count: result.modelCount })
            : t("settings.ai_testSuccess"),
      );
    } catch (err) {
      setTestState("error");
      setTestMessage(
        err instanceof Error
          ? err.message
          : typeof err === "string"
            ? err
            : t("settings.ai_testFailed"),
      );
    }
  }, [endpoint, t, testModel, isActive, activeModel]);

  return (
    <div
      className={`rounded-lg border transition-colors ${
        isActive ? "border-primary/50 bg-primary/5" : "border-border bg-muted/30"
      }`}
    >
      {/* Clickable Header */}
      <div
        className="flex items-center gap-2 p-3 cursor-pointer hover:bg-muted/50"
        onClick={onToggleExpand}
        onKeyUp={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onToggleExpand();
          }
        }}
        tabIndex={0}
        role="button"
        aria-expanded={isExpanded}
      >
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium truncate">
              {endpoint.name || t("common.unnamed", "未命名")}
            </span>
            {isActive && (
              <span className="text-xs text-primary font-medium shrink-0">✓ Active</span>
            )}
          </div>
          <span className="text-xs text-muted-foreground truncate block">
            {endpoint.provider} • {endpoint.models.length} {t("settings.ai_models", "模型")}
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {!isActive && (
            <Button
              variant="outline"
              size="sm"
              className="h-7 text-xs"
              onClick={(e) => {
                e.stopPropagation();
                onSetActive(endpoint.id);
              }}
            >
              {t("settings.ai_activeEndpoint")}
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 text-muted-foreground hover:text-destructive"
            onClick={(e) => {
              e.stopPropagation();
              onRemove(endpoint.id);
            }}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
          <span className="text-muted-foreground text-sm">{isExpanded ? "▲" : "▼"}</span>
        </div>
      </div>

      {/* Collapsible Content */}
      {isExpanded && (
        <div className="p-3 pt-0 space-y-3 border-t border-border/50">
          {/* Name input */}
          <div>
            <label
              htmlFor={`name-${endpoint.id}`}
              className="mb-1 block text-xs text-muted-foreground"
            >
              {t("settings.ai_name", "名称")}
            </label>
            <Input
              id={`name-${endpoint.id}`}
              value={endpoint.name}
              onChange={(e) => onUpdate(endpoint.id, { name: e.target.value })}
              placeholder={t("settings.ai_namePlaceholder", "例如：我的 OpenAI")}
              className="h-8 text-sm"
            />
          </div>

          {/* Provider selector */}
          <div>
            <label
              htmlFor={`provider-${endpoint.id}`}
              className="mb-1 block text-xs text-muted-foreground"
            >
              {t("settings.ai_provider")}
            </label>
            <Select
              value={endpoint.provider || "openai"}
              onValueChange={(v) => {
                const provider = v as AIProviderType;
                const config = PROVIDER_CONFIGS[provider];
                const defaultBaseUrl = getDefaultBaseUrl(provider);
                onUpdate(endpoint.id, {
                  provider,
                  name: config?.name || provider,
                  baseUrl: defaultBaseUrl,
                  useExactRequestUrl: false,
                  models: [],
                  modelsFetched: false,
                });
              }}
            >
              <SelectTrigger className="h-8 text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PROVIDER_OPTIONS.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {endpoint.provider === "chatgpt" && (
            <ChatGPTPlanConnection onConnected={() => onFetchModels(endpoint.id)} />
          )}

          {/* API Key */}
          {endpoint.provider !== "chatgpt" && <div>
            <label
              htmlFor={`apiKey-${endpoint.id}`}
              className="mb-1 block text-xs text-muted-foreground"
            >
              {t("settings.ai_apiKey")}
            </label>
            <PasswordInput
              id={`apiKey-${endpoint.id}`}
              value={endpoint.apiKey}
              onChange={(e) => onUpdate(endpoint.id, { apiKey: e.target.value })}
              placeholder={
                PROVIDER_CONFIGS[endpoint.provider || "openai"]?.keyPlaceholder || "sk-..."
              }
              className="h-8 text-sm"
            />
          </div>}

          {/* Base URL */}
          {endpoint.provider !== "chatgpt" && <div>
            <label
              htmlFor={`baseUrl-${endpoint.id}`}
              className="mb-1 block text-xs text-muted-foreground"
            >
              {exactRequestUrlEnabled
                ? t("settings.ai_exactRequestUrlLabel", "完整请求地址")
                : endpoint.provider === "openai"
                  ? t("settings.ai_baseUrl")
                  : t("settings.ai_baseUrlOptional")}
            </label>
            <Input
              id={`baseUrl-${endpoint.id}`}
              value={endpoint.baseUrl}
              onChange={(e) => onUpdate(endpoint.id, { baseUrl: e.target.value })}
              placeholder={
                PROVIDER_CONFIGS[endpoint.provider || "openai"]?.placeholder ||
                "https://api.example.com"
              }
              className="h-8 text-sm"
            />
            {supportsExactRequestUrl && (
              <div className="mt-2 flex items-center justify-between gap-3 rounded-md border border-border/60 bg-background/50 px-3 py-2">
                <div className="space-y-0.5">
                  <div className="text-xs font-medium text-foreground">
                    {t("settings.ai_exactRequestUrl", "完全自定义请求地址")}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {t(
                      "settings.ai_exactRequestUrlDesc",
                      "启用后将按你填写的地址原样请求，不再自动追加 /v1、/chat/completions 或 /models。",
                    )}
                  </div>
                </div>
                <Switch
                  checked={exactRequestUrlEnabled}
                  onCheckedChange={(checked) =>
                    onUpdate(endpoint.id, { useExactRequestUrl: checked })
                  }
                />
              </div>
            )}
            {!exactRequestUrlEnabled &&
              PROVIDER_CONFIGS[endpoint.provider || "openai"]?.needsV1Suffix && (
                <div className="mt-1 text-[11px] text-muted-foreground">
                  {t(
                    "settings.ai_baseUrlHint",
                    "OpenAI-compatible endpoints append /v1 by default. End the URL with / to use your custom path as-is.",
                  )}
                </div>
              )}
            {endpoint.provider === "ollama" && !endpoint.useExactRequestUrl &&
              <OllamaStatus key={endpoint.id + endpoint.baseUrl}
                endpoint={endpoint} model={testModel !== "__auto__" ? testModel : (isActive && activeModel) || endpoint.models[0]} />}
            <div className="mt-2 space-y-2 rounded-md border border-border/60 bg-background/60 p-2">
              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <div className="text-[11px] text-muted-foreground">
                    {t("settings.ai_requestUrlPreview", "最终请求地址")}
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-6 gap-1 px-2 text-[11px] text-muted-foreground"
                    onClick={handleCopyRequestPreview}
                    disabled={!requestPreview}
                  >
                    <Copy className="h-3 w-3" />
                    {t("common.copy", "复制")}
                  </Button>
                </div>
                <div className="break-all font-mono text-[11px] text-foreground/80">
                  {requestPreview || "—"}
                </div>
              </div>
              <div>
                <div className="mb-1 text-[11px] text-muted-foreground">
                  {t("settings.ai_testModel", "测试模型")}
                </div>
                <Select value={testModel} onValueChange={setTestModel}>
                  <SelectTrigger className="h-8 text-sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__auto__">
                      {t("settings.ai_testModelAuto", "自动选择首个可用模型")}
                    </SelectItem>
                    {endpoint.models.map((model) => (
                      <SelectItem key={model} value={model}>
                        {model}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>}

          {/* Fetch models */}
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                className="h-7 text-xs gap-1"
                disabled={
                  exactRequestUrlEnabled ||
                  (providerRequiresApiKey(endpoint.provider) && !endpoint.apiKey) ||
                  endpoint.modelsFetching
                }
                onClick={() => onFetchModels(endpoint.id)}
              >
                {endpoint.modelsFetching ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <RefreshCw className="h-3 w-3" />
                )}
                {endpoint.modelsFetching
                  ? t("settings.ai_fetchingModels")
                  : t("settings.ai_fetchModels")}
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="h-7 text-xs gap-1"
                disabled={testState === "testing"}
                onClick={handleTestEndpoint}
              >
                {testState === "testing" ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-3 w-3" />
                )}
                {testState === "testing"
                  ? t("settings.ai_testingConnection")
                  : t("settings.ai_testConnection")}
              </Button>
            </div>
            {exactRequestUrlEnabled && (
              <div className="pl-1 text-[11px] text-muted-foreground/85">
                {t(
                  "settings.ai_exactRequestUrlFetchHint",
                  "完全自定义请求地址模式下无法自动推断模型列表地址，请手动添加模型后再测试。",
                )}
              </div>
            )}
            {endpoint.models.length > 0 && (
              <div className="pl-1 text-[11px] text-muted-foreground/85">
                {t("settings.ai_modelsLoaded", { count: endpoint.models.length })}
              </div>
            )}
          </div>
          {testState !== "idle" && testMessage && (
            <div
              className={`flex items-center gap-1 text-xs ${
                testState === "success" ? "text-emerald-600" : "text-destructive"
              }`}
            >
              {testState === "success" ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              )}
              <span>{testMessage}</span>
            </div>
          )}

          {/* Models list + manual add */}
          <div>
            <label
              htmlFor={`newModel-${endpoint.id}`}
              className="mb-1.5 block text-xs text-muted-foreground"
            >
              {t("settings.ai_modelsList")}
            </label>

            {/* Manual add input */}
            <div className="flex items-center gap-1.5 mb-2">
              <Input
                id={`newModel-${endpoint.id}`}
                value={newModelName}
                onChange={(e) => setNewModelName(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={t("settings.ai_addModelPlaceholder")}
                className="h-7 text-xs flex-1"
              />
              <Button
                variant="outline"
                size="sm"
                className="h-7 text-xs gap-1 shrink-0"
                disabled={!newModelName.trim()}
                onClick={handleAddModel}
              >
                <Plus className="h-3 w-3" />
                {t("settings.ai_addModel")}
              </Button>
            </div>

            {/* Model list — searchable */}
            {endpoint.models.length > 0 ? (
              <ModelSearchableList
                models={endpoint.models}
                activeModel={activeModel}
                isEndpointActive={isActive}
                onSelect={(m) => {
                  onSetActive(endpoint.id);
                  onSetActiveModel(m);
                }}
                onRemove={handleRemoveModel}
              />
            ) : (
              <p className="text-xs text-muted-foreground">{t("settings.ai_noModels")}</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function AISettings() {
  const { t } = useTranslation();
  const {
    aiConfig,
    addEndpoint,
    updateEndpoint,
    removeEndpoint,
    setActiveEndpoint,
    setActiveModel,
    updateAIConfig,
    fetchModels,
  } = useSettingsStore();

  const [fetchError, setFetchError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>("chatgpt-plan");

  const activeEndpoint = aiConfig.endpoints.find((ep) => ep.id === aiConfig.activeEndpointId);

  const handleAddEndpoint = useCallback(() => {
    const defaultProvider: AIProviderType = "openai";
    const config = PROVIDER_CONFIGS[defaultProvider];
    const ep: AIEndpoint = {
      id: createEndpointId(),
      name: config?.name || "OpenAI",
      provider: defaultProvider,
      apiKey: "",
      baseUrl: getDefaultBaseUrl(defaultProvider),
      useExactRequestUrl: false,
      models: [],
      modelsFetched: false,
    };
    addEndpoint(ep);
  }, [addEndpoint]);

  const handleFetchModels = useCallback(
    async (endpointId: string) => {
      setFetchError(null);
      try {
        const models = await fetchModels(endpointId);
        if (models.length === 0) {
          setFetchError(
            "No models returned. Check your API key, model access, and whether the base URL points to the API root.",
          );
        } else if (!aiConfig.activeModel) {
          // 自动选中第一个模型（如果当前没有选中任何模型）
          setActiveEndpoint(endpointId);
          setActiveModel(models[0]);
        }
      } catch (err) {
        setFetchError(
          err instanceof Error
            ? err.message
            : typeof err === "string"
              ? err
              : "Failed to fetch models",
        );
      }
    },
    [fetchModels, aiConfig.activeModel, setActiveEndpoint, setActiveModel],
  );

  return (
    <div className="space-y-6 p-4 pt-3">
      {/* Endpoint Management */}
      <section className="rounded-lg bg-muted/60 p-4">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h2 className="text-sm font-medium text-foreground">{t("settings.ai_endpoints")}</h2>
            <p className="text-xs text-muted-foreground mt-0.5">{t("settings.ai_desc")}</p>
          </div>
          <Button variant="outline" onClick={()=>{
            const id="lan-137";
            if(!aiConfig.endpoints.some(ep=>ep.id===id))addEndpoint({id,name:"137服务器",provider:"openai",apiKey:"",baseUrl:"http://192.168.0.137:18041/v1",useExactRequestUrl:false,models:["Qwen3.5-9B"],modelsFetched:false});
            setActiveEndpoint(id);setActiveModel("Qwen3.5-9B");setExpandedId(id);
          }}>137 · Qwen3.5-9B</Button>
        <Button
            variant="outline"
            size="sm"
            className="h-7 text-xs gap-1"
            onClick={handleAddEndpoint}
          >
            <Plus className="h-3 w-3" />
            {t("settings.ai_addEndpoint")}
          </Button>
        </div>

        <div className="space-y-3">
          {aiConfig.endpoints.length === 0 && (
            <p className="text-xs text-muted-foreground text-center py-4">
              {t("settings.ai_noEndpoints")}
            </p>
          )}
          {aiConfig.endpoints.map((ep) => (
            <EndpointCard
              key={ep.id}
              endpoint={ep}
              isActive={ep.id === aiConfig.activeEndpointId}
              isExpanded={expandedId === ep.id}
              activeModel={aiConfig.activeModel}
              onUpdate={updateEndpoint}
              onRemove={removeEndpoint}
              onFetchModels={handleFetchModels}
              onSetActive={setActiveEndpoint}
              onSetActiveModel={setActiveModel}
              onToggleExpand={() => setExpandedId(expandedId === ep.id ? null : ep.id)}
            />
          ))}
        </div>

        {fetchError && <p className="mt-2 text-xs text-destructive">{fetchError}</p>}
      </section>

      {/* Active Model Selection */}
      <section className="rounded-lg bg-muted/60 p-4">
        <h2 className="mb-3 text-sm font-medium text-foreground">{t("settings.ai_activeModel")}</h2>

        {/* Endpoint selector */}
        {aiConfig.endpoints.length > 1 && (
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs text-muted-foreground">{t("settings.ai_activeEndpoint")}</span>
            <Select value={aiConfig.activeEndpointId} onValueChange={setActiveEndpoint}>
              <SelectTrigger className="w-[200px] h-8 text-sm">
                <SelectValue placeholder={t("settings.ai_selectEndpoint")} />
              </SelectTrigger>
              <SelectContent>
                {aiConfig.endpoints.map((ep) => (
                  <SelectItem key={ep.id} value={ep.id}>
                    {ep.name || ep.baseUrl}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        {/* Model selector */}
        <div className="flex items-center justify-between">
          <span className="text-xs text-muted-foreground">{t("settings.model")}</span>
          {activeEndpoint && activeEndpoint.models.length > 0 ? (
            <Select value={aiConfig.activeModel} onValueChange={setActiveModel}>
              <SelectTrigger className="w-[260px] h-8 text-sm">
                <SelectValue placeholder={t("settings.ai_selectModel")} />
              </SelectTrigger>
              <SelectContent className="max-h-[300px]">
                {activeEndpoint.models.map((m) => (
                  <SelectItem key={m} value={m}>
                    {m}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <div className="flex items-center gap-2">
              <Input
                value={aiConfig.activeModel}
                onChange={(e) => setActiveModel(e.target.value)}
                placeholder={t("settings.ai_selectModel")}
                className="w-[260px] h-8 text-sm"
              />
            </div>
          )}
        </div>
        {activeEndpoint && activeEndpoint.models.length === 0 && (
          <p className="mt-2 text-xs text-muted-foreground">{t("settings.ai_noModels")}</p>
        )}
      </section>

      {/* Parameters */}
      <section className="rounded-lg bg-muted/60 p-4 space-y-5">
        <h2 className="text-sm font-medium text-foreground">{t("settings.parameters")}</h2>

        {/* Temperature */}
        <div>
          <h3 className="mb-2 text-xs text-muted-foreground">
            {t("settings.temperature", { value: aiConfig.temperature })}
          </h3>
          <Slider
            min={0}
            max={1}
            step={0.1}
            value={[aiConfig.temperature]}
            onValueChange={([v]) => updateAIConfig({ temperature: v })}
          />
          <div className="mt-2 flex justify-between text-xs text-muted-foreground">
            <span>0</span>
            <span>0.5</span>
            <span>1</span>
          </div>
        </div>

        {/* Max Tokens */}
        <div>
          <h3 className="mb-2 text-xs text-muted-foreground">
            {t("settings.maxTokens", { value: aiConfig.maxTokens ?? 8192 })}
          </h3>
          <Slider
            min={1024}
            max={32768}
            step={1024}
            value={[aiConfig.maxTokens ?? 8192]}
            onValueChange={([v]) => updateAIConfig({ maxTokens: v })}
          />
          <div className="mt-2 flex justify-between text-xs text-muted-foreground">
            <span>1024</span>
            <span>16384</span>
            <span>32768</span>
          </div>
        </div>

        {/* Sliding Window Size */}
        <div>
          <h3 className="mb-2 text-xs text-muted-foreground">
            {t("settings.slidingWindowSize", { value: aiConfig.slidingWindowSize ?? 8 })}
          </h3>
          <Slider
            min={2}
            max={30}
            step={1}
            value={[aiConfig.slidingWindowSize ?? 8]}
            onValueChange={([v]) => updateAIConfig({ slidingWindowSize: v })}
          />
          <div className="mt-2 flex justify-between text-xs text-muted-foreground">
            <span>2</span>
            <span>16</span>
            <span>30</span>
          </div>
        </div>

        {/* Thinking Mode */}
        <div className="space-y-3 border-t border-border/50 pt-4">
          <div className="flex items-center justify-between gap-4">
            <div className="space-y-0.5">
              <div className="text-xs font-medium text-foreground">
                {t("settings.thinkingMode")}
              </div>
              <p className="text-[11px] text-muted-foreground">{t("settings.thinkingModeDesc")}</p>
            </div>
            <Switch
              checked={Boolean(aiConfig.thinkingEnabled)}
              onCheckedChange={(checked) => updateAIConfig({ thinkingEnabled: checked })}
            />
          </div>

          {aiConfig.thinkingEnabled && (
            <div className="space-y-4 rounded-lg border border-border/50 bg-background/60 p-3">
              <div>
                <h3 className="mb-2 text-xs text-muted-foreground">
                  {t("settings.thinkingEffort")}
                </h3>
                <div className="grid grid-cols-3 gap-1.5">
                  {(["low", "medium", "high"] as const).map((level) => (
                    <Button
                      key={level}
                      variant={
                        (aiConfig.thinkingEffort ?? "low") === level ? "default" : "secondary"
                      }
                      size="sm"
                      className="h-7 text-xs"
                      onClick={() => updateAIConfig({ thinkingEffort: level })}
                    >
                      {level === "low"
                        ? t("settings.thinkingEffortLow")
                        : level === "medium"
                          ? t("settings.thinkingEffortMedium")
                          : t("settings.thinkingEffortHigh")}
                    </Button>
                  ))}
                </div>
              </div>

              <div>
                <h3 className="mb-2 text-xs text-muted-foreground">
                  {t("settings.thinkingBudget", { value: aiConfig.thinkingBudget ?? 4096 })}
                </h3>
                <Slider
                  min={1024}
                  max={16384}
                  step={1024}
                  value={[aiConfig.thinkingBudget ?? 4096]}
                  onValueChange={([v]) => updateAIConfig({ thinkingBudget: v })}
                />
                <div className="mt-2 flex justify-between text-xs text-muted-foreground">
                  <span>1024</span>
                  <span>8192</span>
                  <span>16384</span>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Transfer */}
      <section className="space-y-3">
        <h3 className="text-sm font-medium text-foreground">
          {t("settings.transferConfig", "配置迁移")}
        </h3>
        <ConfigTransfer
          label={t("settings.aiConfig", "AI 配置")}
          getData={() => aiConfig}
          applyData={(data) => {
            const d = data as Record<string, unknown>;
            if (d && typeof d === "object") {
              useSettingsStore.setState((s) => ({
                aiConfig: { ...s.aiConfig, ...(d as Partial<typeof s.aiConfig>) },
              }));
            }
          }}
          validate={(d) =>
            typeof d === "object" &&
            d !== null &&
            "endpoints" in d &&
            Array.isArray((d as Record<string, unknown>).endpoints)
          }
        />
      </section>
    </div>
  );
}
