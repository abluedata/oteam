import {
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { ConfigProvider } from "antd";
import { menuTop, workspacePopupBounds } from "../utils/popupLayer";
import "./directoryMenuPortal.less";

const submenuSelector = ".octop-dropdown-menu-submenu-popup";
const popupSelector = ".octop-dropdown," + submenuSelector;

/** Keep native dropdown behavior and give only directory operation menus their own portal. */
export default function DirectoryMenuPortal({
  children,
}: {
  children: ReactNode;
}) {
  const { getPopupContainer: parentContainer } = useContext(
    ConfigProvider.ConfigContext,
  );
  const layer = useRef<HTMLDivElement>(null);
  const slots = useRef(new Map<HTMLElement, HTMLDivElement>());

  const containerFor = useCallback(
    (trigger?: HTMLElement) => {
      const host = layer.current;
      if (
        !host ||
        !trigger ||
        !(
          host.contains(trigger) ||
          (trigger.closest("[data-oteam-directory]") &&
            trigger.closest(".octop-dropdown-trigger"))
        )
      ) {
        return parentContainer?.(trigger) ?? document.body;
      }
      let slot = slots.current.get(trigger);
      if (!slot) {
        slot = document.createElement("div");
        slot.className = "oteam-directory-menu-slot";
        host.appendChild(slot);
        slots.current.set(trigger, slot);
      }
      return slot;
    },
    [parentContainer],
  );

  useLayoutEffect(() => {
    const host = layer.current!;
    const anchors = slots.current;
    let frame = 0;
    const measured = new Set<Element>();
    function place() {
      frame = 0;
      const bounds = workspacePopupBounds();
      const regionWidth = window.innerWidth - bounds.left;
      const visible = new Set<Element>();
      for (const [anchor, slot] of anchors) {
        const popup = slot.querySelector<HTMLElement>(popupSelector);
        if (!popup && !anchor.isConnected) {
          slot.remove();
          anchors.delete(anchor);
          continue;
        }
        if (!popup?.offsetHeight || !anchor.isConnected) continue;
        visible.add(popup);
        visible.add(anchor);
        const ref = anchor.getBoundingClientRect();
        let left = 6;
        let top = ref.top;
        if (popup.matches(submenuSelector)) {
          const beside = ref.right - bounds.left + 3;
          if (beside + popup.offsetWidth + 6 <= regionWidth) left = beside;
          else
            top =
              (anchor.closest(".octop-dropdown")?.getBoundingClientRect()
                .bottom ?? ref.bottom) + 3;
        }
        // A tall submenu can extend past the bottom. Keep every native item scrollable.
        const y = menuTop(
          { top, bottom: ref.bottom },
          popup.offsetHeight,
          false,
          bounds.top,
        );
        slot.style.setProperty("--directory-menu-x", left + "px");
        slot.style.setProperty("--directory-menu-y", y - bounds.top + "px");
      }
      for (const el of measured)
        if (!visible.has(el)) {
          resize?.unobserve(el);
          measured.delete(el);
        }
      for (const el of visible)
        if (!measured.has(el)) {
          resize?.observe(el);
          measured.add(el);
        }
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(place);
    };
    const resize =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(schedule);
    resize?.observe(host);
    // Publish open state before the next key event, independently of layout.
    const observer = new MutationObserver(() => {
      host.toggleAttribute(
        "data-oteam-nav-surface",
        !!host.querySelector(".octop-dropdown:not(.octop-dropdown-hidden)"),
      );
      schedule();
    });
    observer.observe(host, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class"],
    });
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    document.addEventListener("transitionend", schedule, true);
    return () => {
      cancelAnimationFrame(frame);
      resize?.disconnect();
      observer.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      document.removeEventListener("transitionend", schedule, true);
      anchors.clear();
    };
  }, []);
  return (
    <ConfigProvider getPopupContainer={containerFor}>
      {children}
      {createPortal(
        <div ref={layer} className="oteam-directory-menu-layer" />,
        document.body,
      )}
    </ConfigProvider>
  );
}
