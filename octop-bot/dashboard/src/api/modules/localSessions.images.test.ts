import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import i18n from "../../i18n";
import en from "../../locales/en.json";
import { request } from "../request";
import { localSessionsApi } from "./localSessions";

vi.mock("../request", () => ({
  request: vi.fn(),
  requestBlob: vi.fn(),
  requestRawResponse: vi.fn(),
}));
const image = { name: "shot.png", mime_type: "image/png", data: "cG5n" };
const body = { session_key: "codex:one", prompt: "describe", images: [image] };
beforeAll(async () => {
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
});
beforeEach(() => vi.resetAllMocks());

it.each(["create", "send"] as const)(
  "blocks %s with images on an old backend before sending text",
  async (method) => {
    vi.mocked(request).mockRejectedValue(new Error("Not Found"));
    const result =
      method === "send"
        ? localSessionsApi.send(body)
        : localSessionsApi.create({
            ...body,
            provider: "codex",
            workspace_id: "repo",
          });
    await expect(result).rejects.toThrow(/restart|重启/i);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith("/local-sessions/image-support");
  },
);

it("sends the unchanged image payload after checking backend support", async () => {
  vi.mocked(request)
    .mockResolvedValueOnce({ supported: true })
    .mockResolvedValueOnce({ turn_id: "ok" });
  await localSessionsApi.send(body);
  expect(request).toHaveBeenNthCalledWith(2, "/local-sessions/send", {
    method: "POST",
    body: JSON.stringify(body),
  });
});

it("keeps text-only messages compatible with old backends", async () => {
  vi.mocked(request).mockResolvedValue({ turn_id: "ok" });
  await localSessionsApi.send({ ...body, images: [] });
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith(
    "/local-sessions/send",
    expect.anything(),
  );
});
