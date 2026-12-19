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
  return (
    <List
      dataSource={events}
      renderItem={(event) => (
        <List.Item>
          <List.Item.Meta
            title={event.action}
            description={formatServerIsoDateTime(event.created_at, timezone)}
          />
          {event.status}
        </List.Item>
      )}
    />
  );
}
