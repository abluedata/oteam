import { describe, expect, it } from "vitest";

import {
  consoleUrlFromServiceUrl,
  extractHttpUrl,
  isGuidedConnector,
} from "./guidedConnectorUtils";

describe("guided connector helpers", () => {
  it("extracts a pasted URL without surrounding prose", () => {
    expect(extractHttpUrl("Service URL: http://127.0.0.1:8080/api/v1。")).toBe(
      "http://127.0.0.1:8080/api/v1",
    );
    expect(extractHttpUrl("sk-secret")).toBeNull();
  });

  it("derives safe console origins", () => {
    expect(
      consoleUrlFromServiceUrl("weknora", "http://127.0.0.1:8080/api/v1"),
    ).toBe("http://127.0.0.1");
    expect(isGuidedConnector("weknora")).toBe(true);
    expect(isGuidedConnector("notion")).toBe(false);
  });
});
