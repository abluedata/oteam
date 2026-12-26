import { memo } from "react";
import cx from "classnames";
import { customProviderLogo, getProviderLogo } from "../assets/providers";
import antigravity from "../assets/providers/antigravity.svg";
import claude from "../assets/providers/claude.svg";
import gemini from "../assets/providers/gemini-color.png";
import hunyuan from "../assets/providers/hunyuan.svg";
import openai from "../assets/providers/openai-blossom.svg";
import pi from "../assets/acp/pi.png";
import qwen from "../assets/acp/qwen.svg";
import { publicUrl } from "../utils/publicUrl";
import styles from "./ModelIcon.module.less";

// A gateway can serve multiple vendors. Match the model ID before the provider.
function logoFor(ref: string) {
  const parts = ref.toLowerCase().split("/");
  const id = parts[parts.length - 1].trim();
  const family = id.match(/^[a-z0-9]+/)?.[0] ?? "";
  if (/^(gpt\d*|chatgpt|codex|o\d+|openai)$/.test(family)) return openai;
  if (/^(claude|sonnet|opus|haiku)$/.test(family)) return claude;
  if (/^gemini\d*$/.test(family)) return gemini;
  if (family === "hunyuan") return hunyuan;
  if (family === "antigravity") return antigravity;
  if (family === "pi") return pi;
  if (family === "oteam") return publicUrl("logo_mark.svg");
  if (/^qwen\d*$/.test(family)) return qwen;
  if (/^glm\d*$/.test(family)) return getProviderLogo("zhipu");
  return (
    getProviderLogo(family) ??
    (parts.length > 1
      ? getProviderLogo(parts[0].trim().replace(/\s+/g, "-"))
      : undefined)
  );
}

export function RunnerIcon({
  src,
  className,
}: {
  src: string;
  className: string;
}) {
  return (
    <img src={src} alt="" className={cx(className, src === pi && styles.pi)} />
  );
}

interface Props {
  model: string;
  size?: number;
  /** A matching engine mark is already visible beside the selected model. */
  beside?: string;
}

export const ModelIcon = memo(function ModelIcon({
  model,
  size = 16,
  beside,
}: Props) {
  const src = logoFor(model) ?? customProviderLogo;
  if (beside && src === logoFor(beside)) return null;
  return (
    <img
      src={src}
      alt=""
      aria-hidden
      draggable={false}
      width={size}
      height={size}
      className={cx(
        src === openai ? styles.blossom : styles.icon,
        src === pi && styles.pi,
      )}
    />
  );
});
