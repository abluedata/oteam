import { forwardRef, type HTMLAttributes, type ReactNode } from "react";
import type { Components } from "react-virtuoso";
import cx from "classnames";
import type { MessageGroup } from "../utils/messageGrouping";
import styles from "../index.module.less";

export interface VirtuosoListContext {
  historyHeader: ReactNode;
  footer: ReactNode;
}

type VirtuosoListProps = HTMLAttributes<HTMLDivElement> & {
  context?: VirtuosoListContext;
};

const VirtuosoList = forwardRef<HTMLDivElement, VirtuosoListProps>(
  function VirtuosoList(
    { style, children, className, context: _context, ...props },
    ref,
  ) {
    return (
      <div
        ref={ref}
        {...props}
        style={style}
        className={cx(styles.messageListInner, className)}
        data-message-list-inner=""
      >
        {children}
      </div>
    );
  },
);

/** Stable identity — avoid remounting Header/Footer on every parent render. */
export const virtuosoComponents: Components<MessageGroup, VirtuosoListContext> =
  {
    List: VirtuosoList as Components<MessageGroup, VirtuosoListContext>["List"],
    Header: ({ context }) =>
      context?.historyHeader ? <div>{context.historyHeader}</div> : null,
    Footer: ({ context }) =>
      context?.footer ? <div>{context.footer}</div> : null,
  };
