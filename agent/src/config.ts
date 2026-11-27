export type AgentEnv = {
  gatewayUrl: string;
  gatewayKey: string;
  modelsFile: string;
  cuaUrl: string;
  workspace: string;
  state: string;
  ui: string | undefined;
};

const required = ["LOFT_GATEWAY_URL", "LOFT_GATEWAY_KEY", "LOFT_MODELS_FILE", "LOFT_COMPUTER_CUA_URL", "LOFT_WORKSPACE", "LOFT_STATE"] as const;

export function loadEnv(env: Record<string, string | undefined>): AgentEnv {
  const missing = required.filter((name) => !env[name]);
  if (missing.length > 0) {
    throw new Error(`missing environment: ${missing.join(", ")}`);
  }
  const get = (name: (typeof required)[number]) => env[name] ?? "";
  return {
    gatewayUrl: get("LOFT_GATEWAY_URL"),
    gatewayKey: get("LOFT_GATEWAY_KEY"),
    modelsFile: get("LOFT_MODELS_FILE"),
    cuaUrl: get("LOFT_COMPUTER_CUA_URL"),
    workspace: get("LOFT_WORKSPACE"),
    state: get("LOFT_STATE"),
    ui: env["LOFT_AGENT_UI"],
  };
}
