import { beforeEach, describe, expect, it } from "vitest";
import {
  claimPushLock,
  claimSystemPush,
  markPushHandled,
  parseDashboardPushFrame,
  handoffInOpenChat,
  PUSH_HANDLED_TTL_MS,
  readSystemNotifyPermission,
  resolvePushDelivery,
  systemNotificationTag,
  truncatePushText,
  wasPushHandled,
} from "./dashboardPushToast";

describe("parseDashboardPushFrame", () => {
  it("accepts a silent refresh without forwarding any private text", () => {
    const update = {
      type: "dashboard_push",
      refresh_only: true,
      agent_id: "a1",
      thread_id: "t1",
    };
    expect(parseDashboardPushFrame(update)).toEqual({ ...update, text: "" });
    expect(parseDashboardPushFrame({ ...update, text: "private" })).toEqual({
      ...update,
      text: "",
    });
    expect(parseDashboardPushFrame({ ...update, thread_id: "" })).toBeNull();
    expect(
      parseDashboardPushFrame({ ...update, refresh_only: "yes" }),
    ).toBeNull();
  });
  it("recognizes a private report only in its own open web or desktop chat", () => {
    const report = parseDashboardPushFrame({
      type: "dashboard_push",
      message_id: "handoff:run:1:1",
      agent_id: "chief",
      thread_id: "t1",
      text: "result",
    })!;
    expect(handoffInOpenChat(report, "/chat/chief/t1")).toBe(true);
    expect(handoffInOpenChat(report, "/octop-bot/bots/chief/t1")).toBe(true);
    expect(handoffInOpenChat(report, "/chat/chief/t2")).toBe(false);
    expect(
      handoffInOpenChat({ ...report, message_id: undefined }, "/chat/chief/t1"),
    ).toBe(false);
  });
  it("refreshes parallel replies without another toast exclusively in their visible chat", () => {
    const reply = {
      type: "dashboard_push" as const,
      message_id: "parallel-" + "a".repeat(32) + "-reply",
      agent_id: "chief",
      thread_id: "original",
      text: "answer",
    };
    expect(handoffInOpenChat(reply, "/chat/chief/original")).toBe(true);
    expect(handoffInOpenChat(reply, "/chat/chief/another")).toBe(false);
    expect(handoffInOpenChat(reply, "/chat/other/original")).toBe(false);
    expect(
      handoffInOpenChat(
        { ...reply, message_id: "cron:42" },
        "/chat/chief/original",
      ),
    ).toBe(false);
  });
  it("accepts a dashboard_push frame", () => {
    expect(
      parseDashboardPushFrame({
        type: "dashboard_push",
        agent_id: "a1",
        thread_id: "thr_1",
        text: "记得喝水",
        agent_name: "助手",
      }),
    ).toEqual({
      type: "dashboard_push",
      agent_id: "a1",
      thread_id: "thr_1",
      text: "记得喝水",
      agent_name: "助手",
    });
  });

  it("rejects other frame types and incomplete payloads", () => {
    expect(
      parseDashboardPushFrame({ type: "token", content: "hi" }),
    ).toBeNull();
    expect(
      parseDashboardPushFrame({
        type: "dashboard_push",
        agent_id: "a1",
        text: "x",
      }),
    ).toBeNull();
    expect(parseDashboardPushFrame(null)).toBeNull();
  });
});

describe("truncatePushText", () => {
  it("keeps short text intact", () => {
    expect(truncatePushText("记得喝水")).toBe("记得喝水");
  });

  it("truncates long text with an ellipsis", () => {
    const long = "a".repeat(300);
    const out = truncatePushText(long, 80);
    expect(out.length).toBe(81);
    expect(out.endsWith("…")).toBe(true);
  });
});

describe("resolvePushDelivery", () => {
  it("adds a system notification when granted and the page is hidden", () => {
    expect(
      resolvePushDelivery({ permission: "granted", visible: false }),
    ).toEqual({ system: true, offerEnable: false });
    expect(
      resolvePushDelivery({ permission: "granted", visible: true }),
    ).toEqual({ system: false, offerEnable: false });
  });

  it("offers the enable action only while permission is still undecided", () => {
    expect(
      resolvePushDelivery({ permission: "default", visible: true }),
    ).toEqual({ system: false, offerEnable: true });
    expect(
      resolvePushDelivery({ permission: "default", visible: false }),
    ).toEqual({ system: false, offerEnable: true });
    expect(
      resolvePushDelivery({ permission: "denied", visible: true }),
    ).toEqual({ system: false, offerEnable: false });
    expect(
      resolvePushDelivery({ permission: "unsupported", visible: false }),
    ).toEqual({ system: false, offerEnable: false });
  });
});

describe("readSystemNotifyPermission", () => {
  it("treats an insecure or missing Notification API as unsupported", () => {
    expect(readSystemNotifyPermission(false, { permission: "granted" })).toBe(
      "unsupported",
    );
    expect(readSystemNotifyPermission(true, undefined)).toBe("unsupported");
  });

  it("passes through the browser permission", () => {
    expect(readSystemNotifyPermission(true, { permission: "default" })).toBe(
      "default",
    );
    expect(readSystemNotifyPermission(true, { permission: "granted" })).toBe(
      "granted",
    );
    expect(readSystemNotifyPermission(true, { permission: "denied" })).toBe(
      "denied",
    );
  });
});

describe("system notification dedupe", () => {
  const key = "thr_1\n记得喝水";

  beforeEach(() => {
    localStorage.clear();
  });

  it("tags a thread so a later push replaces the previous notice", () => {
    expect(systemNotificationTag("thr_1")).toBe("dash-push:thr_1");
  });

  it("lets a visible tab suppress background copies of the same push", () => {
    markPushHandled(localStorage, key, 1_000);
    expect(wasPushHandled(localStorage, key, 1_500)).toBe(true);
    expect(wasPushHandled(localStorage, key, 1_000 + PUSH_HANDLED_TTL_MS)).toBe(
      false,
    );
  });

  it("gives the system notification to one tab", () => {
    expect(claimPushLock(localStorage, key, "tab-a", 1_000)).toBe(true);
    expect(claimPushLock(localStorage, key, "tab-b", 1_100)).toBe(false);
  });

  it("claims synchronously and lets a visible tab suppress the rest", () => {
    expect(claimSystemPush(localStorage, key, "tab-a", 1_000)).toBe(true);
    expect(claimSystemPush(localStorage, key, "tab-b", 1_100)).toBe(false);
    localStorage.clear();
    markPushHandled(localStorage, key, 2_000);
    expect(claimSystemPush(localStorage, key, "tab-a", 2_100)).toBe(false);
  });
});
