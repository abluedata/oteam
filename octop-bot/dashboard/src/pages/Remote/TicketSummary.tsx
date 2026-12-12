import { useTranslation } from "react-i18next";
import type { Pending } from "../../api/modules/remote/types";

export function StepName({ id }: { id: string }) {
  const { t } = useTranslation();
  const key = /^draft-\d+$/.test(id) ? "draft" : id;
  if (
    ![
      "prototype-draft",
      "draft",
      "review",
      "evidence",
      "verify",
      "contract",
    ].includes(key)
  )
    return <>{id}</>;
  return <>{t("remote.steps." + key)}</>;
}

export function TicketSummary({ item }: { item: Pending }) {
  const { t } = useTranslation();
  const version =
    /^(?:delivery|prototype|execution) · v(\d+) · SHA256 [0-9a-f]{64}\n/.exec(
      item.summary,
    );
  if (item.kind === "decision" || !version) return <p>{item.summary}</p>;
  return (
    <>
      {item.kind === "execution" && <p>{t("remote.contractScope")}</p>}
      <details>
        <summary>{t("remote.checkedContent", { v: version[1] })}</summary>
        <p>{item.summary}</p>
      </details>
    </>
  );
}
