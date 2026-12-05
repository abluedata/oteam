/**
 * Models — admin-only provider management page.
 *
 * Admins can create, edit, enable/disable, test, and delete providers.
 * All providers are globally available to every agent.
 *
 * Layout:
 *  1. Preset providers (from /providers/presets) — shows configured ones via
 *     ProviderCard, unconfigured ones as "click to set up" cards.
 *  2. Custom providers — any configured provider whose name doesn't match a preset.
 *  3. Embedding tab — ONNX + purpose=embedding providers (scheme A).
 */
import { useMemo, useState } from "react";
import { Button, Divider, Empty, Space, Tabs, Typography } from "antd";
import {
  Boxes,
  Images,
  MessageSquareText,
  Mic2,
  Plus,
  RefreshCw,
  Scale,
  Search,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import PageShell from "../../../layouts/PageShell";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import { userCan } from "../../../utils/permissions";
import { useProviders, type ProviderRow } from "./useProviders";
import { isEmbeddingProvider, providerHasCredential } from "./useProviders";
import {
  groupPresets,
  isLocalPreset,
  isPresetProvider,
  partitionCloudPresets,
} from "./presetUtils";
import type { PresetGroup } from "./presetUtils";
import type { ProviderPreset } from "./useProviders";
import {
  CustomProviderModal,
  ActiveModelPool,
  ExternalAgentsSection,
  LoadingState,
  PresetGroupCard,
  PresetProviderCard,
  ProviderCard,
} from "./components";
import { EmbeddingSettingsPanel } from "./components/EmbeddingSettingsPanel";
import styles from "./index.module.less";
import { MediaGenerationSettingsPanel } from "../MediaGeneration";
import { VoiceSettingsPanel } from "../Voice";
import { SearchSettingsPanel } from "../SearchConfig";
import { DecisionSettingsPanel } from "./components/DecisionSettingsPanel";

type ModelCategory =
  | "chat"
  | "embedding"
  | "generation"
  | "voice"
  | "search"
  | "decision";

function resolveModelCategory(
  requestedTab: string | null,
  canChat: boolean,
  canEmbedding: boolean,
  canGeneration: boolean,
  canVoice: boolean,
  canSearch: boolean,
  canDecision: boolean,
): ModelCategory {
  if (requestedTab === "embedding" && canEmbedding) return "embedding";
  if (requestedTab === "generation" && canGeneration) return "generation";
  if (requestedTab === "decision" && canDecision) return "decision";
  if (requestedTab === "voice" && canVoice) return "voice";
  if (requestedTab === "search" && canSearch) return "search";
  if ((requestedTab === "chat" || requestedTab === null) && canChat) {
    return "chat";
  }
  if (canChat) return "chat";
  if (canEmbedding) return "embedding";
  if (canGeneration) return "generation";
  if (canVoice) return "voice";
  if (canDecision) return "decision";
  if (canSearch) return "search";
  return "chat";
}

const { Title } = Typography;

export default function ModelsPage({
  chatOnly = false,
  onConnectionSaved,
}: { chatOnly?: boolean; onConnectionSaved?: () => void } = {}) {
  const { t } = useTranslation();
  const user = useCurrentUser();
  const canProviders = userCan(user, "providers");
  const canOllama = userCan(user, "ollama_models");
  const canExternalAgents = user?.role === "admin" || canProviders || canOllama;
  const canOnnx = userCan(user, "onnx_models");
  const canGeneration = userCan(user, "model_generation");
  const canDecision = userCan(user, "model_decision");
  const canVoice = userCan(user, "voice");
  const canSearch = userCan(user, "search");
  const canChat = canProviders || canOllama || canExternalAgents;
  const canEmbedding = canProviders || canOnnx;
  const {
    providers,
    presets,
    resolvedModels,
    activeModel,
    executionEngine,
    modelReasoning,
    loading,
    error,
    fetchAll,
  } = useProviders();
  const afterConnectionSaved = () => {
    onConnectionSaved?.();
    return fetchAll();
  };
  const [hoveredCard, setHoveredCard] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [showMoreProviders, setShowMoreProviders] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const modelCategory = chatOnly
    ? "chat"
    : resolveModelCategory(
        searchParams.get("tab"),
        canChat,
        canEmbedding,
        canGeneration,
        canVoice,
        canSearch,
        canDecision,
      );
  const setModelCategory = (next: string) => {
    const updated = new URLSearchParams(searchParams);
    if (
      next === "embedding" ||
      next === "generation" ||
      next === "voice" ||
      next === "search" ||
      next === "decision"
    ) {
      updated.set("tab", next);
    } else updated.delete("tab");
    setSearchParams(updated, { replace: true });
  };

  const {
    featured: cloudFeatured,
    more: cloudMore,
    moreCount: moreProvidersCount,
  } = useMemo(
    () =>
      partitionCloudPresets(
        presets.filter(
          (p) =>
            !isLocalPreset(p) &&
            p.purpose !== "embedding" &&
            p.provider_variant !== "embedding",
        ),
        providers,
      ),
    [presets, providers],
  );
  const localPresets = useMemo(
    () =>
      groupPresets(
        presets.filter((p) => {
          if (!isLocalPreset(p)) return false;
          // ONNX lives on the embedding tab.
          if (p.id === "onnx") return false;
          if (p.id === "ollama") return canOllama;
          return canOllama;
        }),
      ),
    [presets, canOllama],
  );
  const showCloudTab = canProviders;
  const hasLocalPresets =
    canOllama &&
    (localPresets.grouped.length > 0 || localPresets.ungrouped.length > 0);
  const hasExternalAgents =
    canExternalAgents && Boolean(executionEngine?.external_agents?.length);
  const showLocalTab = hasLocalPresets || hasExternalAgents;
  const showPresetSection = showCloudTab || showLocalTab;
  const requestedPresetTab = searchParams.get("presetTab");
  const [presetTab, setPresetTab] = useState<"cloud" | "local">(() =>
    requestedPresetTab === "local" || !showCloudTab ? "local" : "cloud",
  );
  const activePresetTab: "cloud" | "local" =
    requestedPresetTab === "local" && showLocalTab
      ? "local"
      : presetTab === "local" && showLocalTab
      ? "local"
      : showCloudTab
      ? "cloud"
      : "local";

  const renderPresetCards = (
    grouped: PresetGroup[],
    singles: ProviderPreset[],
  ) => (
    <>
      {grouped.map((group) => (
        <PresetGroupCard
          key={group.groupKey}
          group={group}
          providers={providers}
          onSaved={afterConnectionSaved}
          isHover={hoveredCard === `group-${group.groupKey}`}
          onMouseEnter={() => setHoveredCard(`group-${group.groupKey}`)}
          onMouseLeave={() => setHoveredCard(null)}
        />
      ))}
      {singles.map((preset) => (
        <PresetProviderCard
          key={preset.id}
          preset={preset}
          providers={providers}
          onSaved={afterConnectionSaved}
          isHover={hoveredCard === `preset-${preset.id}`}
          onMouseEnter={() => setHoveredCard(`preset-${preset.id}`)}
          onMouseLeave={() => setHoveredCard(null)}
        />
      ))}
    </>
  );

  const renderPresetGrid = (
    grouped: PresetGroup[],
    singles: ProviderPreset[],
  ) => {
    if (grouped.length === 0 && singles.length === 0) {
      return (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t("models.noPresetProvidersInTab")}
        />
      );
    }
    return (
      <div className={styles.providerCards}>
        {renderPresetCards(grouped, singles)}
      </div>
    );
  };

  const renderCloudPresetGrid = () => {
    const hasFeatured =
      cloudFeatured.grouped.length > 0 || cloudFeatured.ungrouped.length > 0;
    const hasMore = moreProvidersCount > 0;
    if (!hasFeatured && !hasMore) {
      return (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t("models.noPresetProvidersInTab")}
        />
      );
    }
    return (
      <>
        {(hasFeatured || showMoreProviders) && (
          <div className={styles.providerCards}>
            {renderPresetCards(cloudFeatured.grouped, cloudFeatured.ungrouped)}
            {showMoreProviders &&
              renderPresetCards(cloudMore.grouped, cloudMore.ungrouped)}
          </div>
        )}
        {hasMore && (
          <Button
            type="link"
            size="small"
            className={styles.showMoreProvidersBtn}
            onClick={() => setShowMoreProviders((v) => !v)}
          >
            {showMoreProviders
              ? t("models.hideMoreProviders")
              : t("models.showMoreProviders", { count: moreProvidersCount })}
          </Button>
        )}
      </>
    );
  };

  // Custom chat providers only — embedding-only rows live on the embedding tab.
  const customProviders = useMemo<ProviderRow[]>(() => {
    return providers
      .filter((p) => !isPresetProvider(p, presets) && !isEmbeddingProvider(p))
      .sort((a, b) => {
        if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
        return a.id - b.id;
      });
  }, [providers, presets]);

  const hasContent =
    presets.length > 0 || providers.length > 0 || hasExternalAgents;

  const renderLocalTabContent = () => (
    <>
      {hasLocalPresets && (
        <div className={styles.localSubSection}>
          <div className={styles.localSubSectionTitle}>
            {t("models.localServicesTitle", "本地模型服务")}
          </div>
          {renderPresetGrid(localPresets.grouped, localPresets.ungrouped)}
        </div>
      )}
      {hasLocalPresets && hasExternalAgents && (
        <Divider style={{ margin: "20px 0" }} />
      )}
      {hasExternalAgents && (
        <ExternalAgentsSection
          executionEngine={executionEngine}
          onChanged={afterConnectionSaved}
        />
      )}
    </>
  );

  return (
    <PageShell
      title={t(chatOnly ? "models.chatModelsTab" : "pageShell.models.title")}
      subtitle={chatOnly ? undefined : t("pageShell.models.subtitle")}
      actions={
        modelCategory === "chat" || modelCategory === "embedding" ? (
          <Space>
            <Button
              icon={<RefreshCw size={14} />}
              onClick={() => void fetchAll()}
            >
              {t("common.refresh")}
            </Button>
          </Space>
        ) : null
      }
    >
      {!chatOnly && (
        <Tabs
          activeKey={modelCategory}
          onChange={setModelCategory}
          items={[
            ...(canChat
              ? [
                  {
                    key: "chat",
                    label: (
                      <Space className={styles.modelTabLabel} size={6}>
                        <MessageSquareText size={15} />
                        {t("models.chatModelsTab")}
                      </Space>
                    ),
                  },
                ]
              : []),
            ...(canEmbedding
              ? [
                  {
                    key: "embedding",
                    label: (
                      <Space className={styles.modelTabLabel} size={6}>
                        <Boxes size={15} />
                        {t("models.embeddingModelsTab")}
                      </Space>
                    ),
                  },
                ]
              : []),
            ...(canGeneration
              ? [
                  {
                    key: "generation",
                    label: (
                      <Space className={styles.modelTabLabel} size={6}>
                        <Images size={15} />
                        {t("models.generationModelsTab")}
                      </Space>
                    ),
                  },
                ]
              : []),
            ...(canVoice
              ? [
                  {
                    key: "voice",
                    label: (
                      <Space className={styles.modelTabLabel} size={6}>
                        <Mic2 size={15} />
                        {t("models.voiceModelsTab")}
                      </Space>
                    ),
                  },
                ]
              : []),
            ...(canDecision
              ? [
                  {
                    key: "decision",
                    label: (
                      <Space className={styles.modelTabLabel} size={6}>
                        <Scale size={15} />
                        {t("models.decisionModelsTab")}
                      </Space>
                    ),
                  },
                ]
              : []),
            ...(canSearch
              ? [
                  {
                    key: "search",
                    label: (
                      <Space className={styles.modelTabLabel} size={6}>
                        <Search size={15} />
                        {t("models.searchModelsTab")}
                      </Space>
                    ),
                  },
                ]
              : []),
          ]}
        />
      )}
      {modelCategory === "generation" ? (
        <MediaGenerationSettingsPanel />
      ) : modelCategory === "voice" ? (
        <VoiceSettingsPanel />
      ) : modelCategory === "search" ? (
        <SearchSettingsPanel />
      ) : modelCategory === "decision" ? (
        <DecisionSettingsPanel
          openRouterProviderId={
            providers.find(
              (provider) =>
                providerHasCredential(provider) &&
                (provider.name === "openrouter" ||
                  (provider.base_url ?? "").includes("openrouter.ai")),
            )?.id
          }
        />
      ) : modelCategory === "embedding" ? (
        loading ? (
          <LoadingState message={t("models.loadingProviders")} />
        ) : error ? (
          <LoadingState message={error} error onRetry={() => void fetchAll()} />
        ) : (
          <EmbeddingSettingsPanel
            providers={providers}
            presets={presets}
            canProviders={canProviders}
            canOnnx={canOnnx}
            onSaved={afterConnectionSaved}
          />
        )
      ) : loading ? (
        <LoadingState message={t("models.loadingProviders")} />
      ) : error ? (
        <LoadingState message={error} error onRetry={() => void fetchAll()} />
      ) : !hasContent ? (
        <Empty description={t("models.noProvidersHint")} />
      ) : (
        <>
          <ActiveModelPool
            resolvedModels={resolvedModels}
            activeModel={activeModel}
            executionEngine={executionEngine}
            modelReasoning={modelReasoning}
            providers={providers}
            onSaved={afterConnectionSaved}
          />

          <Divider style={{ margin: "24px 0" }} />

          {showPresetSection && (
            <>
              <Title level={5} style={{ marginBottom: 12 }}>
                {t("models.presetProviders")}
              </Title>
              <Tabs
                activeKey={activePresetTab}
                onChange={(key) => {
                  const nextKey = key === "local" ? "local" : "cloud";
                  setPresetTab(nextKey);
                  if (searchParams.has("presetTab")) {
                    const updated = new URLSearchParams(searchParams);
                    if (nextKey === "local") updated.set("presetTab", "local");
                    else updated.delete("presetTab");
                    setSearchParams(updated, { replace: true });
                  }
                }}
                items={[
                  showCloudTab
                    ? {
                        key: "cloud",
                        label: t("models.presetCloud"),
                        children: renderCloudPresetGrid(),
                      }
                    : null,
                  showLocalTab
                    ? {
                        key: "local",
                        label: t("models.presetLocal"),
                        children: renderLocalTabContent(),
                      }
                    : null,
                ].filter((item) => item !== null)}
              />
            </>
          )}

          {canProviders && (
            <>
              {(presets.length > 0 || customProviders.length > 0) && (
                <Divider style={{ margin: "20px 0" }} />
              )}
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  marginBottom: 12,
                }}
              >
                <Title level={5} style={{ margin: 0 }}>
                  {t("models.customProviders")}
                </Title>
                <Button
                  type="primary"
                  size="small"
                  icon={<Plus size={13} />}
                  onClick={() => setAddOpen(true)}
                >
                  {t("models.addCustomProvider")}
                </Button>
              </div>
              {customProviders.length > 0 ? (
                <div className={styles.providerCards}>
                  {customProviders.map((p) => (
                    <ProviderCard
                      key={p.id}
                      provider={p}
                      onSaved={afterConnectionSaved}
                      isHover={hoveredCard === String(p.id)}
                      onMouseEnter={() => setHoveredCard(String(p.id))}
                      onMouseLeave={() => setHoveredCard(null)}
                      apiPrefix="/admin/providers"
                    />
                  ))}
                </div>
              ) : (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={t("models.noCustomProvidersHint")}
                />
              )}
            </>
          )}
        </>
      )}

      {modelCategory === "chat" && (
        <CustomProviderModal
          open={addOpen && canProviders}
          onClose={() => setAddOpen(false)}
          onSaved={afterConnectionSaved}
          apiPrefix="/admin/providers"
        />
      )}
    </PageShell>
  );
}
