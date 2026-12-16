import { expect, it } from "vitest";
import { containedPoint } from "./browserCanvas";
const frame = { width: 1280, height: 800 };
const rect = { left: 10, top: 25, width: 560, height: 690 };
it("rejects letterboxing, includes origin and excludes bottom edge", () => {
  const point = (x: number, y: number) =>
    containedPoint(rect, { clientX: 10 + x, clientY: 25 + y }, frame);
  expect(point(280, 345)).toEqual({ x: 640, y: 400 });
  expect(point(280, 100)).toBeNull();
  expect(point(0, 170)).toEqual({ x: 0, y: 0 });
  expect(point(559.99, 519.99)).toEqual({ x: 1279, y: 799 });
  expect(point(20, 520)).toBeNull();
  expect(point(560, 200)).toBeNull();
});
it("maps portrait content to cropped CSS pixels only once", () => {
  const box = { left: 0, top: 0, width: 600, height: 400 };
  const portrait = { width: 400, height: 800 };
  expect(
    containedPoint(box, { clientX: 20, clientY: 40 }, portrait),
  ).toBeNull();
  expect(
    containedPoint(box, { clientX: 300, clientY: 200 }, portrait, {
      x: 42,
      y: 8,
      width: 200,
      height: 400,
    }),
  ).toEqual({ x: 142, y: 208 });
});
