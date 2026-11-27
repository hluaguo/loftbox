export type AgentEnv = {
  gatewayUrl: string;
  gatewayKey: string;
  modelsFile: string;
  workspace: string;
  state: string;
  maxSteps?: number;
};

const required = ["LOFT_GATEWAY_URL", "LOFT_GATEWAY_KEY", "LOFT_MODELS_FILE", "LOFT_WORKSPACE"] as const;

export function loadEnv(env: Record<string, string | undefined>): AgentEnv {
  const get = (k: string): string => {
    const v = env[k];
    if (v === undefined || v === "") throw new Error(`missing environment variable ${k}`);
    return v;
  };
  for (const k of required) get(k);
  const state = env["LOFT_STATE"] || env["HOME"];
  if (!state) throw new Error("missing environment variable LOFT_STATE or HOME");
  let maxSteps: number | undefined;
  const rawSteps = env["LOFT_MAX_STEPS"];
  if (rawSteps !== undefined && rawSteps !== "") {
    const parsed = Number(rawSteps);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      throw new Error(`invalid LOFT_MAX_STEPS: ${rawSteps}`);
    }
    maxSteps = parsed;
  }
  return {
    gatewayUrl: get("LOFT_GATEWAY_URL"),
    gatewayKey: get("LOFT_GATEWAY_KEY"),
    modelsFile: get("LOFT_MODELS_FILE"),
    workspace: get("LOFT_WORKSPACE"),
    state,
    maxSteps,
  };
}
