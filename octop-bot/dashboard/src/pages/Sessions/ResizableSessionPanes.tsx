import { Fragment, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import styles from "./Sessions.module.less";

const HANDLE = 7;
const STORAGE = "oteam:sessions:split-sizes:v1";

function equalSizes(count: number) {
  return Array.from({ length: count }, () => 1 / count);
}

function readSizes(key: string, count: number) {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    if (
      Array.isArray(value) &&
      value.length === count &&
      value.every(
        (n) => typeof n === "number" && Number.isFinite(n) && n > 0,
      ) &&
      Math.abs(value.reduce((a, b) => a + b, 0) - 1) < 0.001
    )
      return value as number[];
  } catch {
    // A restricted webview can still resize for the current visit.
  }
  return equalSizes(count);
}

export function resizeSessionPair(
  sizes: number[],
  pair: number,
  delta: number,
  min: number,
): number[] {
  const total = sizes[pair] + sizes[pair + 1];
  const floor = Math.min(min, total / 2);
  const leading = Math.max(floor, Math.min(total - floor, sizes[pair] + delta));
  return sizes.map((size, i) =>
    i === pair ? leading : i === pair + 1 ? total - leading : size,
  );
}

export function ResizableSessionPanes({
  direction,
  panes,
}: {
  direction: "horizontal" | "vertical";
  panes: { id: string; content: ReactNode }[];
}) {
  const { t } = useTranslation();
  const vertical = direction === "vertical";
  const container = useRef<HTMLDivElement>(null);
  const key = [STORAGE, direction, panes.length].join(":");
  const [layout, setLayout] = useState(() => ({
    key,
    sizes: readSizes(key, panes.length),
  }));
  const sizes =
    layout.key === key ? layout.sizes : readSizes(key, panes.length);
  const drag = useRef<{
    id: number;
    pair: number;
    from: number;
    sizes: number[];
    current: number[];
    key: string;
  } | null>(null);
  const span = () =>
    Math.max(
      1,
      (vertical
        ? container.current?.clientHeight ?? 0
        : container.current?.clientWidth ?? 0) -
        HANDLE * (panes.length - 1),
    );
  const update = (next: number[], persist: boolean) => {
    setLayout({ key, sizes: next });
    if (persist) {
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        /* optional */
      }
    }
  };
  const track = sizes
    .flatMap((size, i) => [
      `minmax(0,${size}fr)`,
      ...(i < sizes.length - 1 ? [`${HANDLE}px`] : []),
    ])
    .join(" ");
  const label = t("workspaceSessions.resizePaneDivider", "调整会话窗格尺寸");
  return (
    <div
      ref={container}
      className={`${styles.splitRow} ${
        vertical ? styles.splitRowVertical : ""
      }`}
      data-testid="sessions-split-row"
      style={
        vertical ? { gridTemplateRows: track } : { gridTemplateColumns: track }
      }
    >
      {panes.map((pane, i) => (
        <Fragment key={pane.id}>
          {pane.content}
          {i < panes.length - 1 && (
            <div
              role="separator"
              tabIndex={0}
              aria-label={label}
              title={label}
              aria-orientation={vertical ? "horizontal" : "vertical"}
              aria-valuenow={Math.round(
                (100 * sizes[i]) / (sizes[i] + sizes[i + 1]),
              )}
              className={styles.splitHandle}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                drag.current = {
                  id: event.pointerId,
                  pair: i,
                  from: vertical ? event.clientY : event.clientX,
                  sizes,
                  current: sizes,
                  key,
                };
                event.currentTarget.setPointerCapture(event.pointerId);
                event.preventDefault();
              }}
              onPointerMove={(event) => {
                const active = drag.current;
                if (
                  !active ||
                  active.id !== event.pointerId ||
                  active.pair !== i ||
                  active.key !== key
                )
                  return;
                const available = span();
                const coordinate = vertical ? event.clientY : event.clientX;
                active.current = resizeSessionPair(
                  active.sizes,
                  i,
                  (coordinate - active.from) / available,
                  Math.min(0.25, (vertical ? 140 : 220) / available),
                );
                update(active.current, false);
              }}
              onLostPointerCapture={(event) => {
                const active = drag.current;
                if (
                  !active ||
                  active.id !== event.pointerId ||
                  active.pair !== i
                )
                  return;
                drag.current = null;
                if (active.key === key) update(active.current, true);
              }}
              onDoubleClick={() => update(equalSizes(panes.length), true)}
              onKeyDown={(event) => {
                const back = vertical ? "ArrowUp" : "ArrowLeft";
                const forward = vertical ? "ArrowDown" : "ArrowRight";
                if (event.key === "Enter" || event.key === "Home")
                  update(equalSizes(panes.length), true);
                else if (event.key === back || event.key === forward) {
                  update(
                    resizeSessionPair(
                      sizes,
                      i,
                      event.key === back ? -0.04 : 0.04,
                      Math.min(0.25, (vertical ? 140 : 220) / span()),
                    ),
                    true,
                  );
                } else return;
                event.preventDefault();
              }}
            />
          )}
        </Fragment>
      ))}
    </div>
  );
}
