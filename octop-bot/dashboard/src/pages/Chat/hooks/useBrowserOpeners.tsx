import { Modal, Button, Space } from "antd";
import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useChatNavigate } from "../ChatRouteContext";
import { showConfirmModal } from "../../../utils/confirmModal";
import { browserApi } from "../../../api/modules/browser";
import type { EgoBrowser } from "../../../hooks/useEgoBrowser";
import {
  shouldJumpToChromeInstall,
  WORKBENCH_BROWSER_PATH,
} from "../utils/chromeInstallGate";

export function useBrowserOpeners({
  browserSessionId,
  bridgeConnectionId,
  isMobile,
  resolvedAgentId,
  ego,
  toggleBrowserPanel,
  openBrowserTab,
  openEgoTab,
}: {
  browserSessionId: string | null;
  bridgeConnectionId: string | null;
  isMobile: boolean;
  resolvedAgentId: string | null | undefined;
  ego: EgoBrowser;
  toggleBrowserPanel: () => void;
  openBrowserTab: () => void;
  openEgoTab: () => void;
}) {
  const [pickerScope, pick] = useState("");
  const chromeCheckInFlightRef = useRef(false);
  const navigate = useChatNavigate();
  const { t } = useTranslation();
  const ensureChromeThen = useCallback(
    async (then: () => void) => {
      // A live session means Chrome is already running — skip the probe.
      if (!browserSessionId) {
        if (chromeCheckInFlightRef.current) return;
        chromeCheckInFlightRef.current = true;
        try {
          const env = await browserApi.checkEnvStatus(resolvedAgentId);
          if (shouldJumpToChromeInstall(env)) {
            // Peer Chromium install is not tunneled — only nudge local install UX.
            if (bridgeConnectionId) {
              showConfirmModal(
                {
                  title: t("browserWorkspace.chromeMissingTitle"),
                  content: t("chat.remoteExpert.manageToast"),
                  okText: t("common.confirm"),
                  cancelText: t("common.cancel"),
                },
                { isMobile },
              );
              return;
            }
            showConfirmModal(
              {
                title: t("browserWorkspace.chromeMissingTitle"),
                content: t("browserWorkspace.chromeMissingJumpToInstall"),
                okText: t("common.confirm"),
                cancelText: t("common.cancel"),
                onOk: () => {
                  navigate(WORKBENCH_BROWSER_PATH);
                },
              },
              { isMobile },
            );
            return;
          }
        } catch {
          // Probe failed — keep the existing open-panel behavior.
        } finally {
          chromeCheckInFlightRef.current = false;
        }
      }
      then();
    },
    [
      browserSessionId,
      bridgeConnectionId,
      isMobile,
      navigate,
      resolvedAgentId,
      t,
    ],
  );

  const handleToggleBrowserPanel = useCallback(() => {
    if (ego.available && ego.session && ego.session.state !== "ended")
      return openEgoTab();
    if (ego.available) return pick(ego.scope);
    void ensureChromeThen(toggleBrowserPanel);
  }, [
    ensureChromeThen,
    toggleBrowserPanel,
    ego.available,
    ego.session,
    ego.scope,
    openEgoTab,
  ]);

  const handleOpenBrowserTab = useCallback(() => {
    void ensureChromeThen(openBrowserTab);
  }, [ensureChromeThen, openBrowserTab]);

  const enginePicker =
    ego.available && !!pickerScope && pickerScope === ego.scope ? (
      <Modal
        open
        title={t("chat.remoteBrowserTitle")}
        onCancel={() => pick("")}
        footer={null}
      >
        <Space>
          <Button
            onClick={() => {
              pick("");
              void ensureChromeThen(toggleBrowserPanel);
            }}
          >
            {t("ego.builtin")}
          </Button>
          <Button
            type="primary"
            onClick={() => {
              pick("");
              openEgoTab();
            }}
          >
            ego-lite
          </Button>
        </Space>
      </Modal>
    ) : null;
  return { handleToggleBrowserPanel, handleOpenBrowserTab, enginePicker };
}
