import type { ByokConfig, Health, HealthLlm, ServerLlmProvider } from "../api/types.ts";
import type { DevOptionsDraft } from "./requestBuilder.ts";

export const MODEL_ID_RE = /^[A-Za-z0-9._:/-]{1,100}$/;

export const USER_DEFAULT_ENGINE_LABEL = "AI Máy chủ (Mặc định)";
export const SERVER_AI_UNAVAILABLE_MESSAGE =
  "AI máy chủ chưa được cấu hình. Vui lòng liên hệ quản trị viên để thiết lập nhà cung cấp AI cho máy chủ trước khi tổng hợp bản tin.";

export const PROVIDER_LABELS: Record<ServerLlmProvider, string> = {
  gemini: "Gemini",
  groq: "Groq",
  openai: "OpenAI",
  local: "Local",
};

export const SERVER_PROVIDER_OPTIONS: ReadonlyArray<{
  value: ServerLlmProvider;
  label: string;
}> = [
  { value: "gemini", label: "Gemini" },
  { value: "groq", label: "Groq" },
  { value: "openai", label: "OpenAI" },
  { value: "local", label: "Local" },
];

export const PROVIDER_MODEL_PRESETS: Record<ServerLlmProvider, readonly string[]> = {
  gemini: ["gemini-3.5-flash-lite"],
  groq: ["qwen/qwen3.8-27b"],
  openai: ["gpt-4.1-mini", "gpt-4.1"],
  local: [],
};

const REMOTE_PROVIDERS: readonly ServerLlmProvider[] = ["gemini", "groq", "openai"];

export function isKnownServerProvider(value: string | null | undefined): value is ServerLlmProvider {
  return value === "gemini" || value === "groq" || value === "openai" || value === "local";
}

export function formatProviderName(provider: string | null | undefined): string {
  if (!provider) return "Mặc định server";
  return isKnownServerProvider(provider) ? PROVIDER_LABELS[provider] : provider;
}

export function isServerAiAvailable(health: Health | null | undefined): boolean {
  if (!health?.llm) return true;
  if (typeof health.llm.server_ai === "boolean") {
    return health.llm.server_ai;
  }
  if (typeof health.llm.default_provider === "string") {
    if (health.llm.default_provider === "unavailable") return false;
    if (health.llm.default_provider === "local") return true;
    if (Array.isArray(health.llm.configured_providers)) {
      return health.llm.configured_providers.includes(health.llm.default_provider);
    }
  }
  return true;
}

export function isServerProviderConfigured(
  provider: ServerLlmProvider,
  llm: HealthLlm | undefined,
): boolean {
  if (provider === "local") return true;
  if (!Array.isArray(llm?.configured_providers)) return false;
  return llm.configured_providers.includes(provider);
}

export function getUnconfiguredRemoteProviders(llm: HealthLlm | undefined): ServerLlmProvider[] {
  return REMOTE_PROVIDERS.filter((provider) => !isServerProviderConfigured(provider, llm));
}

export function isModelInputDisabled(
  provider: "" | ServerLlmProvider,
  llm: HealthLlm | undefined,
  hasByok: boolean,
): boolean {
  if (hasByok) return true;
  if (provider === "local") return true;
  if (provider === "" && llm?.default_provider === "local") return true;
  return false;
}

export function getModelPresetsForSelection(
  provider: "" | ServerLlmProvider,
  llm: HealthLlm | undefined,
): string[] {
  const effectiveProvider =
    provider !== ""
      ? provider
      : isKnownServerProvider(llm?.default_provider)
        ? llm.default_provider
        : null;

  if (!effectiveProvider || effectiveProvider === "local") {
    return [];
  }

  const presets = [...PROVIDER_MODEL_PRESETS[effectiveProvider]];
  const defaultModel = llm?.default_model?.trim();
  if (
    provider === "" &&
    defaultModel &&
    MODEL_ID_RE.test(defaultModel) &&
    !presets.includes(defaultModel)
  ) {
    presets.unshift(defaultModel);
  }
  return presets;
}

export function validateModelId(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!MODEL_ID_RE.test(trimmed)) {
    return "Model ID chỉ chứa chữ cái, số và các ký tự . _ : / - (1–100 ký tự).";
  }
  return null;
}

export function formatServerDefaultHelper(llm: HealthLlm | undefined): string {
  if (!llm) {
    return "Mặc định máy chủ: không có thông tin nhà cung cấp từ /api/health.";
  }
  const provider = llm.default_provider?.trim();
  const model = llm.default_model?.trim();
  if (!provider) {
    return "Mặc định máy chủ: Chưa cấu hình.";
  }
  if (provider === "unavailable" || !isKnownServerProvider(provider)) {
    return "Mặc định máy chủ: Chưa cấu hình.";
  }
  if (provider === "local") {
    return "Mặc định máy chủ: Local (pipeline nội bộ, không dùng LLM).";
  }
  const configured = isServerProviderConfigured(provider, llm);
  const name = PROVIDER_LABELS[provider];
  const base = model ? `${name} · ${model}` : name;
  return configured
    ? `Mặc định máy chủ: ${base}.`
    : `Mặc định máy chủ: ${base} (Chưa cấu hình khóa API).`;
}

export function resolveStudioRun(
  action: "quick" | "input",
  draft: DevOptionsDraft,
  llm: HealthLlm | undefined,
  byokConfig: ByokConfig,
) {
  const byok = byokConfig.apiKey.trim() ? byokConfig : undefined;
  const useOverride = action === "quick" && draft.enabled && !byok;
  const provider = useOverride ? draft.provider : "";
  const model = useOverride && !isModelInputDisabled(provider, llm, false) ? draft.model.trim() : "";
  const options = { ...draft, provider, model };
  if (byok) {
    return { options, byok, engineLabel: `BYOK · ${byok.model?.trim() || "LLM"}`, unavailable: false };
  }

  const destination = provider || llm?.default_provider;
  if (
    (!provider && llm?.server_ai === false) ||
    (destination && (!isKnownServerProvider(destination) ||
      (Array.isArray(llm?.configured_providers) && !isServerProviderConfigured(destination, llm))))
  ) {
    return { options, byok, engineLabel: "dịch vụ AI chưa khả dụng", unavailable: true };
  }
  if (!isKnownServerProvider(destination)) {
    return { options, byok, engineLabel: "Mặc định server", unavailable: false };
  }

  const name = PROVIDER_LABELS[destination];
  const effectiveModel = destination === "local" ? ""
    : model || (destination === llm?.default_provider ? llm.default_model?.trim() : "");
  const engineLabel = effectiveModel ? `${name} · ${effectiveModel}` : name;
  return { options, byok, engineLabel, unavailable: false };
}

export function formatDevPipelineLabel(params: {
  hasByok: boolean;
  byokModel?: string;
  devOptions: DevOptionsDraft;
  llm?: HealthLlm;
  fallbackLocalLabel?: string;
}): string {
  const {
    hasByok,
    byokModel,
    devOptions,
    llm,
    fallbackLocalLabel = "local/bm25-lsa",
  } = params;
  const noVerifySuffix = devOptions.enabled && !devOptions.verify ? "-noverify" : "";

  if (hasByok) {
    return `byok/${byokModel?.trim() || "default"}${noVerifySuffix}`;
  }

  if (devOptions.enabled) {
    const hasProviderOrModel = devOptions.provider !== "" || devOptions.model.trim().length > 0;
    const base = `${devOptions.backend}/${devOptions.embedding}${noVerifySuffix}`;
    if (!hasProviderOrModel) {
      return base;
    }
    if (devOptions.provider === "local") {
      return `local · ${base}`;
    }
    const providerKey = devOptions.provider || llm?.default_provider || "server";
    const model = devOptions.model.trim();
    const llmPart = model ? `${providerKey}/${model}` : providerKey;
    return `${llmPart} · ${base}`;
  }

  return fallbackLocalLabel;
}
