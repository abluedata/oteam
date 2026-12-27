import { expect, it } from "vitest";
import { canResumePhone, parsePhoneLink } from "./cloud";
it("keeps the key and route in the invitation fragment", () => {
  const route = "a".repeat(64) + "." + "B".repeat(87);
  expect(
    parsePhoneLink("https://oteam.ablue.top/phone#ABCDEFGHIJKL." + route),
  ).toEqual({ code: "ABCDEFGHIJKL", route });
  expect(parsePhoneLink("ABCDEFGHIJKL")).toBeUndefined();
  expect(parsePhoneLink("ABCDEFGHIJKL." + route + "/bad")).toBeUndefined();
});

it("opens a new Mac invitation instead of resuming an unrelated device", () => {
  const route = "a".repeat(64) + "." + "B".repeat(87);
  const other = "b".repeat(64) + "." + "C".repeat(87);
  expect(canResumePhone(route, "")).toBe(true);
  expect(canResumePhone(route, "ABCDEFGHIJKL." + route)).toBe(true);
  expect(canResumePhone(route, "ABCDEFGHIJKL." + other)).toBe(false);
  expect(canResumePhone(undefined, "ABCDEFGHIJKL." + route)).toBe(false);
});
