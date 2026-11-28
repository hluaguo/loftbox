export type HostedTool = {
  readonly tool: string
  readonly label: string
}

export const gatewayHostedTools: readonly HostedTool[] = [
  { tool: "web_search", label: "Web search" },
  { tool: "web_fetch", label: "Web fetch" },
  { tool: "code_execution", label: "Code execution" },
  { tool: "file_search", label: "File search" },
  { tool: "remote_mcp", label: "Remote MCP" },
]

export function hostedToolLabel(tool: string): string {
  return gatewayHostedTools.find((entry) => entry.tool === tool)?.label ?? tool.replaceAll("_", " ")
}
