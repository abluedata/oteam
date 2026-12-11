import { useLayoutEffect } from "react";
import { directorySelector, workspacePopupBounds } from "../utils/popupLayer";
import "./workspacePopupBoundary.less";

const drawerSelector = ".octop-drawer:not(.octop-drawer-inline)";
const openDrawerSelector = drawerSelector + ".octop-drawer-open";
const modalWrap = ".octop-modal-wrap";
const portalLandmarks =
  directorySelector +
  "," +
  drawerSelector +
  "," +
  modalWrap +
  ",[data-oteam-nav-surface]";

function intersectsLandmarks(node: Node) {
  return (
    node instanceof Element &&
    (node.matches(portalLandmarks) ||
      Boolean(node.querySelector(portalLandmarks)))
  );
}

/**
 * Native Ant Design dialogs portal to document.body. Scope their mask and focus
 * surface to the workspace while retaining the component's own portal and events.
 */
export default function WorkspacePopupBoundary() {
  useLayoutEffect(() => {
    const html = document.documentElement;
    const observed = new Set<Element>();
    const sheets = new Set<HTMLElement>();
    let frame = 0;
    function updateEdge() {
      const { left, top, directoryHeight } = workspacePopupBounds();
      html.style.setProperty("--oteam-popup-edge", left + "px");
      html.style.setProperty("--oteam-popup-top", top + "px");
      html.style.setProperty(
        "--oteam-directory-popup-height",
        directoryHeight + "px",
      );
      html.toggleAttribute(
        "data-oteam-stacked-popup",
        top > 0 &&
          Boolean(
            document.querySelector(
              "[data-oteam-nav-surface]," + openDrawerSelector,
            ) ||
              Array.from(
                document.querySelectorAll<HTMLElement>(modalWrap),
              ).some((el) => el.getClientRects().length),
          ),
      );
    }
    const resize =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(updateEdge);
    function sync() {
      frame = 0;
      const targets = new Set(document.querySelectorAll(directorySelector));
      for (const old of observed) {
        if (!targets.has(old)) {
          resize?.unobserve(old);
          observed.delete(old);
        }
      }
      for (const target of targets) {
        if (!observed.has(target)) {
          resize?.observe(target);
          observed.add(target);
        }
      }
      updateEdge();
      const open = new Set(
        document.querySelectorAll<HTMLElement>(openDrawerSelector),
      );
      for (const sheet of sheets) {
        if (!open.has(sheet)) sheets.delete(sheet);
      }
      for (const sheet of open) {
        if (sheets.has(sheet)) continue;
        const hasModal = Array.from(
          document.querySelectorAll<HTMLElement>(modalWrap),
        ).some((el) => el.getClientRects().length > 0);
        sheet.dataset.oteamSheet = sheets.size || hasModal ? "nested" : "first";
        sheets.add(sheet);
      }
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(sync);
    }
    const mutation = new MutationObserver((changes) => {
      if (
        changes.some((change) =>
          change.type === "attributes"
            ? change.attributeName === "data-oteam-nav-surface" ||
              observed.has(change.target as Element) ||
              (change.target as Element).matches(portalLandmarks)
            : [...change.addedNodes, ...change.removedNodes].some(
                intersectsLandmarks,
              ),
        )
      )
        schedule();
    });
    html.setAttribute("data-oteam-workspace-popups", "");
    sync();
    mutation.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [
        "class",
        "style",
        "hidden",
        "data-oteam-directory",
        "data-oteam-navigation",
        "data-oteam-nav-surface",
      ],
    });
    window.addEventListener("resize", updateEdge);
    // Sliding a directory can change its visible edge without changing its width.
    document.addEventListener("transitionend", schedule, true);
    return () => {
      cancelAnimationFrame(frame);
      resize?.disconnect();
      mutation.disconnect();
      window.removeEventListener("resize", updateEdge);
      document.removeEventListener("transitionend", schedule, true);
      html.removeAttribute("data-oteam-workspace-popups");
      html.removeAttribute("data-oteam-stacked-popup");
      for (const property of [
        "--oteam-popup-edge",
        "--oteam-popup-top",
        "--oteam-directory-popup-height",
      ])
        html.style.removeProperty(property);
      document
        .querySelectorAll<HTMLElement>("[data-oteam-sheet]")
        .forEach((sheet) => delete sheet.dataset.oteamSheet);
    };
  }, []);
  return null;
}
