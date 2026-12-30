import type { Transport } from "@modelcontextprotocol/client";
import { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";
import { z } from "zod";
import type { WorkspaceAppsApi } from "../../api/modules/workspaceApps";
import { responseStatus } from "./appRefresh";

const table = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
const data = z.record(z.string(), z.unknown());
const ref = { id: z.string(), revision: z.number().int().positive() };
const operation = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("list"),
    table,
    limit: z.number().optional(),
    after: z.string().optional(),
  }),
  z.object({ op: z.literal("insert"), table, data }),
  z.object({ op: z.literal("update"), table, ...ref, data }),
  z.object({ op: z.literal("delete"), table, ...ref }),
  z.object({ op: z.literal("summary"), table, field: z.string() }),
]);

// Only the port handed over by this document receives responses. App ID,
// release, user and expert selection all come from the trusted host.
export function connectAppTools(
  port: MessagePort,
  api: WorkspaceAppsApi,
  id: string,
  version: number,
  ask: (text: string) => Promise<string>,
  onDirty?: (dirty: boolean, text?: string) => void,
) {
  const bridge = new AppBridge(
    null,
    { name: "OTeam", version: "1.0.0" },
    { serverTools: {} },
  );
  let active = 0;
  let baseline: string | undefined;
  async function call(name: string, args: Record<string, unknown>) {
    switch (name) {
      case "load": {
        const { content } = await api.readData(id, version || undefined);
        const value = content ? JSON.parse(content) : null;
        baseline = content;
        return value;
      }
      case "save": {
        const content = JSON.stringify(args.value);
        if (
          content === undefined ||
          new TextEncoder().encode(content).length > 65536
        )
          throw new Error("size");
        const guarded = args.guarded === true;
        if (guarded && baseline === undefined) throw new Error("unread");
        try {
          await api.saveData(
            id,
            content,
            guarded ? baseline : undefined,
            version || undefined,
          );
        } catch (error) {
          if (guarded && responseStatus(error) === 409) return false;
          throw error;
        }
        baseline = content;
        return guarded ? true : null;
      }
      case "records": {
        const action = operation.parse(args);
        if (
          ["source", "events"].includes(action.table) &&
          action.op !== "list" &&
          action.op !== "summary"
        ) {
          throw new Error("read_only");
        }
        return api.runtime(id, version, action);
      }
      case "ask":
        if (
          version > 0 &&
          typeof args.prompt === "string" &&
          args.prompt.trim() &&
          args.prompt.length <= 4000
        )
          return ask(args.prompt);
    }
    throw new Error("unsupported");
  }
  bridge.oncalltool = async ({ name, arguments: args }) => {
    active++;
    try {
      if (active > 8) throw new Error("busy");
      const value = await call(name, args ?? {});
      return { content: [{ type: "text", text: JSON.stringify(value) }] };
    } catch {
      return {
        isError: true,
        content: [{ type: "text", text: "operation_failed" }],
      };
    } finally {
      active--;
    }
  };
  const transport: Transport = {
    async start() {
      port.onmessage = ({ data }) => {
        if (
          data?.jsonrpc === "2.0" &&
          data.method === "notifications/oteam/dirty" &&
          typeof data.params?.dirty === "boolean"
        ) {
          const { dirty, text } = data.params;
          if (dirty && typeof text === "string" && text.length <= 1024 * 1024)
            onDirty?.(true, text);
          else onDirty?.(dirty);
          return;
        }
        if (
          data?.jsonrpc === "2.0" &&
          [
            "ui/initialize",
            "ui/notifications/initialized",
            "tools/call",
          ].includes(data.method)
        )
          transport.onmessage?.(data);
      };
    },
    async send(message) {
      port.postMessage(message);
    },
    async close() {
      port.close();
      transport.onclose?.();
    },
  };
  void bridge.connect(transport).catch(() => port.close());
  return () => {
    void bridge.close();
  };
}
