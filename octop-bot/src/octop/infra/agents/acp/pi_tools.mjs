import { readFileSync } from "node:fs"

// Loaded explicitly with all other extensions, project trust and tools disabled.
export default function (pi) {
  const tools = JSON.parse(process.env.OTEAM_PI_TOOLS || "[]")
  delete process.env.OTEAM_PI_TOOLS
  const path = process.env.OTEAM_PI_SPECS
  delete process.env.OTEAM_PI_SPECS
  const specs = path ? JSON.parse(readFileSync(path, "utf8")) : {}
  for (const [name, spec] of Object.entries(specs)) {
    pi.registerTool({
      name, label: name, ...spec,
      async execute(id, _args, _signal, _update, ctx) {
        const reply = await ctx.ui.input("oteam-mcp", id)
        if (!reply) throw new Error("Oteam tool unavailable")
        const result = JSON.parse(reply)
        if (result.isError) throw new Error(result.content[0]?.text || "Oteam tool failed")
        return { content: result.content, details: {} }
      },
    })
  }

  pi.on("tool_call", async (event, ctx) => {
    const request = { id: event.toolCallId, name: event.toolName, args: event.input }
    try {
      if (tools.includes(event.toolName) && await ctx.ui.confirm("oteam", JSON.stringify(request))) return
    } catch {
      // A disconnected approval channel cannot authorize a tool.
    }
    return { block: true, reason: "Oteam denied this tool call" }
  })
  pi.on("session_start", (_event, ctx) => {
    pi.setActiveTools(tools)
    ctx.ui.notify("oteam-tools-ready", "info")
  })
}
