import { useState } from "react";
import { Button, Input, Select, List } from "antd";
import { useTranslation } from "react-i18next";
import {
  egoApi,
  type Catalog,
  type Access,
} from "../../api/modules/egoBrowser";
import styles from "./EgoViewport.module.less";
import ResourceCredential from "./ResourceCredential";
export type ManageProps = {
  agent: string;
  catalog: Catalog;
  write: (fn: () => Promise<unknown>) => void;
};
export default function PageGrants({ agent, catalog, write }: ManageProps) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [resource, setResource] = useState("");
  return (
    <>
      <List
        dataSource={catalog.pages}
        renderItem={(p) => (
          <List.Item>
            <List.Item.Meta
              title={p.name}
              description={
                <>
                  {p.url}
                  <br />
                  {p.resource}
                  {p.continuous === undefined && (
                    <div>{t("ego.oldServer")}</div>
                  )}
                  {p.access === "control" && p.continuous === false && (
                    <div>
                      {t("ego.legacy")}
                      {catalog.can_manage && (
                        <Button
                          type="link"
                          onClick={() =>
                            write(() => egoApi.grant(agent, p, "control"))
                          }
                        >
                          {t("ego.upgrade")}
                        </Button>
                      )}
                    </div>
                  )}
                  {p.autofill && p.access === "control" && (
                    <ResourceCredential
                      supported={catalog.autofill_available === true}
                      key={agent + ":" + p.page_id + ":" + p.version}
                      agent={agent}
                      page={p}
                      write={write}
                    />
                  )}
                </>
              }
            />
            <Select
              style={{ minWidth: 115 }}
              disabled={!catalog.can_manage}
              value={p.access}
              options={["deny", "view", "control"].map((value) => ({
                value,
                label: t("ego." + value),
              }))}
              onChange={(v: Access) => write(() => egoApi.grant(agent, p, v))}
            />
          </List.Item>
        )}
      />
      {catalog.can_manage && (
        <form
          className={styles.row}
          onSubmit={(e) => {
            e.preventDefault();
            write(async () => {
              await egoApi.page(name, url, resource);
              setName("");
              setUrl("");
              setResource("");
            });
          }}
        >
          <Input
            required
            value={name}
            placeholder={t("ego.name")}
            onChange={(e) => setName(e.target.value)}
          />
          <Input
            required
            type="url"
            value={url}
            placeholder="https://"
            onChange={(e) => setUrl(e.target.value)}
          />
          <Input
            value={resource}
            placeholder={t("ego.resource")}
            onChange={(e) => setResource(e.target.value)}
          />
          <Button htmlType="submit">{t("ego.add")}</Button>
        </form>
      )}
    </>
  );
}
