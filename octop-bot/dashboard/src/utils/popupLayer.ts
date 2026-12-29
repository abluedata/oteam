/** Responsive boundaries for dialogs and menus portaled outside the workspace. */
export const directorySelector =
  "[data-oteam-navigation],[data-oteam-directory]";

export function workspacePopupBounds() {
  let railRight = 0,
    dirRight = 0,
    dirTop = 0;
  for (const element of document.querySelectorAll<HTMLElement>(
    directorySelector,
  )) {
    const rect = element.getBoundingClientRect();
    if (
      !rect.width ||
      !rect.height ||
      rect.right <= 0 ||
      getComputedStyle(element).visibility === "hidden"
    )
      continue;
    if (element.hasAttribute("data-oteam-navigation"))
      railRight = Math.max(railRight, rect.right);
    else if (rect.right > dirRight) {
      dirRight = rect.right;
      dirTop = rect.top;
    }
  }
  // When the directory itself is the mobile page, reserve a usable region
  // above the dialog. A one-column directory must not consume its full width.
  const stack = dirRight > railRight && window.innerWidth - dirRight < 200;
  const left = Math.min(
    window.innerWidth,
    Math.ceil(stack ? railRight : Math.max(railRight, dirRight)),
  );
  const directoryHeight = stack
    ? Math.min(210, Math.round(Math.max(0, window.innerHeight - dirTop) * 0.3))
    : 0;
  return {
    left,
    top: stack ? Math.ceil(Math.max(0, dirTop) + directoryHeight) : 0,
    directoryHeight,
  };
}

export function menuTop(
  anchor: Pick<DOMRect, "top" | "bottom">,
  height: number,
  alignBottom: boolean,
  floor = 0,
) {
  const gap = 6;
  const top = alignBottom ? anchor.bottom - height : anchor.top;
  return Math.max(
    floor + gap,
    Math.min(top, window.innerHeight - height - gap),
  );
}

/**
 * Horizontal position for a compact popover menu triggered from the left rail.
 * Keeps the menu flush beside the navigation rail (not pushed past the
 * secondary directory), clamped within the viewport on narrow screens.
 */
export function railMenuLeft(
  anchor: Pick<DOMRect, "right">,
  width: number,
  navRight = 0,
) {
  const gap = 8;
  const margin = 8;
  const edge = Math.max(anchor.right, navRight);
  const maxLeft = Math.max(margin, window.innerWidth - width - margin);
  return Math.min(Math.max(margin, Math.round(edge + gap)), maxLeft);
}
