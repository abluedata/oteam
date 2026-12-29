import { useState, type CSSProperties } from "react";
import { Star, UserRound } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { BotAppearance, WorkspaceBot } from "../../api/modules/octopBot";
import {
  expertPortraitSrc,
  expertPresetSrc,
} from "../../components/AvatarPicker/presets/expert";
import { useAuthImageSrc } from "../../hooks/useAuthImageSrc";
import { resolveExpertAvatarUrl } from "../Experts/components/iconForName";
// Static first frame of public/octop-mascot-peek.webp, trimmed for small avatars.
import octopMascot from "../../assets/avatars/octop-mascot.webp";
import styles from "./characters.module.less";

// Map every legacy/stored character shape to a modern Oteam expert SVG portrait
// so historical records never render legacy cartoon SVGs.
const SHAPE_PORTRAIT_IDS: Record<string, string> = {
  gumdrop: "default",
  star: "scene-marketing",
  moon: "scene-content-creation",
  gem: "scene-design",
  hex: "scene-data",
  peanut: "general-assistant",
  bunny: "expert-docs",
  kitty: "scene-tech",
  acorn: "karpathy-knowledge-base",
  wave: "scene-media",
  squircle: "office-automation",
  zed: "expert-engineering",
  saucer: "multi-agent-orchestrator",
  beacon: "ai-safety-guardian",
  plus: "scene-healthcare",
  magnet: "business-operations",
  pebbles: "expert-flowchart",
  cushion: "scene-education",
  ring: "ai-coding-coach",
};

const FALLBACK_PORTRAIT_IDS = [
  "default",
  "scene-default",
  "expert-flowchart",
  "office-automation",
  "multi-agent-orchestrator",
  "scene-tech",
  "business-operations",
  "ai-coding-coach",
  "general-assistant",
] as const;

const INKS: Record<string, readonly [string, string]> = {
  charcoal: ["#141416", "#F1F2F4"],
  graphite: ["#2D2D2D", "#D6D6DA"],
  rose: ["#EC2F6B", "#FF5A7A"],
  sky: ["#0AA8D6", "#2EE6E0"],
  tangerine: ["#FF6900", "#FF8A2E"],
  cobalt: ["#082DFF", "#5C78FF"],
  black: ["#000000", "#FFFFFF"],
  brown: ["#9A6B44", "#7C5332"],
  red: ["#FF3E51", "#E02135"],
  orange: ["#FF6B1A", "#FF5E00"],
  yellow: ["#FFB020", "#F59E0B"],
  green: ["#10B981", "#059669"],
  cyan: ["#06B6D4", "#0891B2"],
  blue: ["#2563EB", "#3B82F6"],
  violet: ["#8B5CF6", "#7C3AED"],
  magenta: ["#F43F85", "#E11D74"],
  gray: ["#8A8F98", "#6E737B"],
  aurora: ["#00B8D4", "#2EE6E0"],
};

export const octopCharacter = { shape: "octop", color: "blue" } as const;
export const shapeIds = [
  octopCharacter.shape,
  ...Object.keys(SHAPE_PORTRAIT_IDS),
];
export const inkIds = Object.keys(INKS);

export function portraitUrlForCharacter(shape: string, seed?: string): string {
  const mapped = SHAPE_PORTRAIT_IDS[shape];
  if (mapped) return expertPortraitSrc(expertPresetSrc(mapped));
  const key = seed || shape || "default";
  const hash = Array.from(key).reduce(
    (n, c) => (n * 31 + c.charCodeAt(0)) >>> 0,
    0,
  );
  const fallbackId = FALLBACK_PORTRAIT_IDS[hash % FALLBACK_PORTRAIT_IDS.length];
  return expertPortraitSrc(expertPresetSrc(fallbackId));
}

export function appearanceOf(bot?: WorkspaceBot): BotAppearance {
  const appearance: BotAppearance = bot?.avatar ?? {
    ...(bot?.is_main ? octopCharacter : { shape: "gumdrop", color: "blue" }),
    source: bot?.icon_url ? "photo" : "character",
  };
  return visibleAppearance(appearance, bot?.is_main);
}

function visibleAppearance(look: BotAppearance, chief = false): BotAppearance {
  if (look.shape === "whale" && chief) return { ...look, ...octopCharacter };
  return {
    ...look,
    shape: look.shape === "whale" ? "gumdrop" : look.shape,
    color: look.color === "deepseek" ? "blue" : look.color,
  };
}

export type BotMotion =
  | "idle"
  | "working"
  | "thinking"
  | "searching"
  | "waiting";

export function colorStyle(color: string): CSSProperties {
  const hex = /^#[0-9a-f]{6}$/i.test(color) ? color : undefined;
  const [light, dark] = INKS[color] ?? [
    hex || INKS.blue[0],
    hex || INKS.blue[1],
  ];
  return { "--bot-color": light, "--bot-dark": dark } as CSSProperties;
}

export function BotCharacter({
  bot,
  look: requestedLook,
  photo,
  size = 32,
  state = "idle",
  admin = false,
  badges = true,
  animatedPortrait = true,
}: {
  bot?: WorkspaceBot;
  look?: BotAppearance;
  photo?: string | null;
  size?: number;
  state?: BotMotion;
  admin?: boolean;
  badges?: boolean;
  animatedPortrait?: boolean;
}) {
  const { t } = useTranslation();
  const look = requestedLook
    ? visibleAppearance(requestedLook, bot?.is_main)
    : appearanceOf(bot);
  const seed = bot?.agent_id || look.shape + look.color;
  const phase = Array.from(seed).reduce(
    (n, c) => (n * 31 + c.charCodeAt(0)) >>> 0,
    0,
  );
  const chief = Boolean(bot?.is_main);
  const isMascot = look.shape === octopCharacter.shape;
  const preferExplicitPhoto =
    look.source === "photo" ||
    (!requestedLook && !isMascot && !chief && Boolean(photo ?? bot?.icon_url));
  const url = preferExplicitPhoto
    ? resolveExpertAvatarUrl(photo ?? bot?.icon_url)
    : null;
  const { src } = useAuthImageSrc(url ?? "");
  const [failed, setFailed] = useState("");
  const [hovered, setHovered] = useState(false);
  const showPhoto = Boolean(src && src !== failed);
  const fallbackPortraitUrl = isMascot
    ? null
    : portraitUrlForCharacter(look.shape, bot?.agent_id);
  const badge = !badges
    ? null
    : state === "waiting"
    ? "waiting"
    : state !== "idle"
    ? "working"
    : admin
    ? "admin"
    : bot?.is_main
    ? "chief"
    : null;
  return (
    <span
      data-bot-avatar={bot?.agent_id}
      data-shape={look.shape}
      data-ink={isMascot ? octopCharacter.color : look.color}
      data-motion={state}
      data-chief={chief || undefined}
      data-hovered={(!chief && hovered) || undefined}
      onPointerEnter={(event) => {
        if (!chief && event.pointerType === "mouse") setHovered(true);
      }}
      onPointerLeave={() => setHovered(false)}
      onPointerCancel={() => setHovered(false)}
      data-gesture={phase % 2 === 0 ? "hop" : "sway"}
      data-compact={size < 24 || undefined}
      className={styles.mark}
      style={
        {
          ...colorStyle(look.color),
          width: size,
          height: size,
          "--bot-phase": `-${phase % 5039}ms`,
          "--bot-breath": `${3800 + (phase % 1100)}ms`,
        } as CSSProperties
      }
    >
      {showPhoto ? (
        <img
          className={styles.photo}
          src={src}
          alt=""
          draggable={false}
          onError={() => setFailed(src)}
        />
      ) : isMascot ? (
        size >= 48 && animatedPortrait && (chief || hovered) ? (
          <picture className={styles.mascotPortrait}>
            <source
              media="(prefers-reduced-motion: no-preference)"
              srcSet={`${import.meta.env.BASE_URL}octop-mascot-${
                state === "working" ? "type" : "peek"
              }.webp`}
            />
            <img
              className={styles.mascot}
              src={octopMascot}
              alt=""
              draggable={false}
            />
          </picture>
        ) : (
          <img
            className={styles.mascot}
            src={octopMascot}
            alt=""
            draggable={false}
          />
        )
      ) : (
        <img
          className={styles.photo}
          src={fallbackPortraitUrl ?? portraitUrlForCharacter("gumdrop")}
          alt=""
          draggable={false}
        />
      )}
      {badge && (
        <span
          className={styles.badge}
          data-badge={badge}
          role="img"
          aria-label={t(
            badge === "admin" ? "octopBot.admin" : "octopBot.avatar." + badge,
          )}
        >
          {badge === "waiting" ? (
            "?"
          ) : badge === "working" ? null : (
            <Star size={Math.max(8, size * 0.27)} fill="currentColor" />
          )}
        </span>
      )}
    </span>
  );
}

export function GroupCharacter({
  members,
  size = 36,
}: {
  members: WorkspaceBot[];
  size?: number;
}) {
  const count = members.length === 1 ? 2 : Math.max(1, members.length);
  const side =
    count === 1
      ? size
      : count === 2
      ? (size * 2) / 3
      : count === 3
      ? (size * 5) / 9
      : size / 2;
  const rest = size - side;
  const seats =
    count <= 2
      ? [
          [0, 0],
          [rest, rest],
        ]
      : count === 3
      ? [
          [rest / 2, 0],
          [0, rest],
          [rest, rest],
        ]
      : [
          [0, 0],
          [rest, 0],
          [0, rest],
          [rest, rest],
        ];
  return (
    <span
      className={styles.cluster}
      data-group-avatar=""
      style={{ width: size, height: size }}
    >
      {seats.slice(0, Math.min(4, count)).map(([left, top], i) => (
        <span
          key={i}
          className={styles.seat}
          style={{ left, top, width: side, height: side }}
        >
          {i === 3 && members.length > 4 ? (
            <small>+{members.length - 3}</small>
          ) : members[i] ? (
            <BotCharacter
              bot={members[i]}
              size={side}
              badges={false}
              animatedPortrait={false}
            />
          ) : (
            <UserRound size={side * 0.8} />
          )}
        </span>
      ))}
    </span>
  );
}
