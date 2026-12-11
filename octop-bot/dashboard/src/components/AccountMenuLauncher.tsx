import { useId, useRef, type ReactNode } from "react";
import { Popover } from "antd";
import { ChevronDown, ChevronUp } from "lucide-react";
import WorkspaceMenuSurface from "../layouts/WorkspaceMenuSurface";
import styles from "./AvatarDropdown.module.less";

interface Props {
  avatar: ReactNode;
  sidebar: boolean;
  compact: boolean;
  name: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}

export default function AccountMenuLauncher({
  avatar,
  sidebar,
  compact,
  name,
  open,
  onOpenChange,
  children,
}: Props) {
  const ref = useRef<HTMLButtonElement>(null),
    id = useId();
  if (!sidebar)
    return (
      <Popover
        content={children}
        trigger="click"
        open={open}
        onOpenChange={onOpenChange}
        placement="topLeft"
        arrow={false}
        overlayClassName={styles.menuPopover}
        destroyOnHidden
        getPopupContainer={() => document.body}
      >
        <button
          type="button"
          aria-label={name}
          className={styles.triggerCompact}
        >
          {avatar}
        </button>
      </Popover>
    );
  const Chevron = open ? ChevronUp : ChevronDown;
  return (
    <>
      <button
        type="button"
        ref={ref}
        className={compact ? styles.triggerCompact : styles.triggerExpanded}
        aria-label={name}
        title={name}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => onOpenChange(!open)}
        onKeyDown={(event) => {
          if (["ArrowUp", "ArrowDown"].includes(event.key)) {
            event.preventDefault();
            onOpenChange(true);
          }
        }}
      >
        {avatar}
        {!compact && (
          <>
            <span className={styles.triggerName}>{name}</span>
            <Chevron
              size={14}
              strokeWidth={1.8}
              className={styles.triggerChevron}
            />
          </>
        )}
      </button>
      {open && ref.current && (
        <WorkspaceMenuSurface
          id={id}
          role="dialog"
          label={name}
          anchor={ref.current}
          alignBottom
          onClose={() => onOpenChange(false)}
        >
          {children}
        </WorkspaceMenuSurface>
      )}
    </>
  );
}
