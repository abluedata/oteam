export interface CanvasPoint {
  x: number;
  y: number;
}

/** Map a screen pointer position to canvas pixel coordinates. */
export function getCanvasCoords(
  canvas: HTMLCanvasElement | null,
  e: { clientX: number; clientY: number },
): CanvasPoint {
  if (!canvas) return { x: 0, y: 0 };
  const rect = canvas.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return { x: 0, y: 0 };
  const scaleX = canvas.width / rect.width;
  const scaleY = canvas.height / rect.height;
  return {
    x: Math.round((e.clientX - rect.left) * scaleX),
    y: Math.round((e.clientY - rect.top) * scaleY),
  };
}

/** Paint a JPEG base64 frame onto a canvas (WebSocket stream). */
export function paintBase64JpegToCanvas(
  canvas: HTMLCanvasElement | null,
  base64Data: string,
): void {
  if (!canvas) return;
  const img = new Image();
  img.onload = () => {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    if (canvas.width !== img.width || canvas.height !== img.height) {
      canvas.width = img.width;
      canvas.height = img.height;
    }
    ctx.imageSmoothingEnabled = true;
    if ("imageSmoothingQuality" in ctx) {
      ctx.imageSmoothingQuality = "high";
    }
    ctx.drawImage(img, 0, 0);
  };
  img.src = `data:image/jpeg;base64,${base64Data}`;
}

/** Paint a screenshot blob onto a canvas (HTTP polling). */
export async function paintBlobToCanvas(
  canvas: HTMLCanvasElement | null,
  blob: Blob,
): Promise<boolean> {
  if (!canvas) return false;
  const bitmap = await createImageBitmap(blob);
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
  bitmap.close();
  return true;
}

export function clearCanvas(canvas: HTMLCanvasElement | null): void {
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
}

/** Invert object-fit: contain. The optional source rectangle is already in CSS pixels. */
export function containedPoint(
  rect: Pick<DOMRect, "left" | "top" | "width" | "height">,
  pointer: { clientX: number; clientY: number },
  frame: { width: number; height: number },
  source = { x: 0, y: 0, width: frame.width, height: frame.height },
): CanvasPoint | null {
  const scale = Math.min(rect.width / frame.width, rect.height / frame.height);
  if (
    !Number.isFinite(scale) ||
    scale <= 0 ||
    frame.width <= 0 ||
    frame.height <= 0
  )
    return null;
  const u =
    (pointer.clientX - rect.left - (rect.width - frame.width * scale) / 2) /
    (frame.width * scale);
  const v =
    (pointer.clientY - rect.top - (rect.height - frame.height * scale) / 2) /
    (frame.height * scale);
  if (!(u >= 0 && u < 1 && v >= 0 && v < 1)) return null;
  return {
    x: source.x + Math.floor(u * source.width),
    y: source.y + Math.floor(v * source.height),
  };
}
