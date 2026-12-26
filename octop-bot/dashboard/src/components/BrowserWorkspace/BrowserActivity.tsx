import { useTranslation } from "react-i18next";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import { formatServerIsoDateTime } from "../../utils/formatMessageTime";
import { List } from "antd";
import type { Catalog } from "../../api/modules/egoBrowser";
export default function BrowserActivity({
  events,
}: {
  events: Catalog["events"];
}) {
  const timezone = useServerTimezone();
  const { t } = useTranslation();
  return (
    <details style={{ marginTop: 16 }}>
      <summary style={{ cursor: "pointer" }}>{t("ego.events")}</summary>
      <div style={{ maxHeight: "min(320px, 40vh)", overflowY: "auto" }}>
        <List
          pagination={{ pageSize: 5, showSizeChanger: false, size: "small" }}
          dataSource={events}
          renderItem={(event) => (
            <List.Item>
              <List.Item.Meta
                title={event.action}
                description={formatServerIsoDateTime(
                  event.created_at,
                  timezone,
                )}
              />
              {event.status}
            </List.Item>
          )}
        />
      </div>
    </details>
  );
}
