import type { WorkspaceStatus } from "@loftbox/shared/api"

export type Connector = NonNullable<WorkspaceStatus["connectors"]>[number]

export function connectorPrompt(connector: Connector): string {
  return `Use the ${connector.name} connector to `
}

export function withPrompt(text: string, prompt: string): string {
  const kept = text.trimEnd()
  return kept.length === 0 ? prompt : `${kept}\n\n${prompt}`
}
