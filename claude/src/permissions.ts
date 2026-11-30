import type { PermissionOption, RequestPermissionOutcome } from "@agentclientprotocol/sdk";
import type { PermissionResult, PermissionUpdate } from "@anthropic-ai/claude-agent-sdk";

export type Decision = "allow" | "allow_always" | "reject" | "cancel";

export const exitPlanTool = "ExitPlanMode";
export const declinedMessage = "User declined tool execution.";

const toolOptions: PermissionOption[] = [
  { optionId: "allow", name: "Allow once", kind: "allow_once" },
  { optionId: "allow_always", name: "Always allow", kind: "allow_always" },
  { optionId: "reject", name: "Deny", kind: "reject_once" },
];

const planOptions: PermissionOption[] = [
  { optionId: "allow", name: "Start this plan", kind: "allow_once" },
  { optionId: "reject", name: "Keep planning", kind: "reject_once" },
];

export function permissionOptions(toolName: string): PermissionOption[] {
  return toolName === exitPlanTool ? planOptions : toolOptions;
}

export function decisionFrom(outcome: RequestPermissionOutcome): Decision {
  if (outcome.outcome === "cancelled") return "cancel";
  if (outcome.optionId === "allow" || outcome.optionId === "allow_always") return outcome.optionId;
  return "reject";
}

export function sessionUpdates(toolName: string, suggestions: readonly PermissionUpdate[] = []): PermissionUpdate[] {
  if (suggestions.length > 0) return suggestions.map((suggestion) => ({ ...suggestion, destination: "session" }));
  return [{ type: "addRules", rules: [{ toolName }], behavior: "allow", destination: "session" }];
}

export function permissionResult(input: {
  toolName: string;
  toolInput: Record<string, unknown>;
  toolUseID: string;
  decision: Decision;
  suggestions?: readonly PermissionUpdate[];
}): PermissionResult {
  const { toolName, toolInput, toolUseID, decision, suggestions } = input;
  if (decision === "allow" || decision === "allow_always") {
    const updatedPermissions: PermissionUpdate[] | undefined =
      toolName === exitPlanTool
        ? [{ type: "setMode", mode: "default", destination: "session" }]
        : decision === "allow_always"
          ? sessionUpdates(toolName, suggestions)
          : undefined;
    return {
      behavior: "allow",
      updatedInput: toolInput,
      toolUseID,
      decisionClassification: decision === "allow_always" ? "user_permanent" : "user_temporary",
      ...(updatedPermissions === undefined ? {} : { updatedPermissions }),
    };
  }
  return {
    behavior: "deny",
    message: decision === "cancel" ? "User cancelled tool execution." : declinedMessage,
    toolUseID,
    decisionClassification: "user_reject",
    ...(decision === "cancel" ? { interrupt: true } : {}),
  };
}
