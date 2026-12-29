import type { SVGProps } from "react";

export interface AppFeatureIconProps
  extends Omit<SVGProps<SVGSVGElement>, "width" | "height" | "strokeWidth"> {
  size?: number | string;
  strokeWidth?: number;
}

/**
 * Custom Oteam "Apps" feature mark: three rounded module tiles paired with
 * a crisp four-point Orbit Synergy spark star in the top-right quadrant.
 * Follows Lucide's 24x24 stroke geometry and uses `currentColor` so it adapts
 * cleanly to light, dark, and inverted active-nav surfaces.
 */
export function AppFeatureIcon({
  size = 18,
  strokeWidth = 1.8,
  className,
  ...rest
}: AppFeatureIconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-icon="app-feature"
      className={className}
      {...rest}
    >
      <rect x="3" y="3" width="7" height="7" rx="2.2" />
      <rect x="3" y="14" width="7" height="7" rx="2.2" />
      <rect x="14" y="14" width="7" height="7" rx="2.2" />
      <path
        d="M17.5 2.2C17.85 5.25 18.75 6.15 21.8 6.5C18.75 6.85 17.85 7.75 17.5 10.8C17.15 7.75 16.25 6.85 13.2 6.5C16.25 6.15 17.15 5.25 17.5 2.2Z"
        fill="currentColor"
        fillOpacity="0.16"
      />
    </svg>
  );
}

export default AppFeatureIcon;
