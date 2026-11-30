export type Config = {
  executable: string;
  workspace: string;
  env: Record<string, string | undefined>;
  gateway?: { modelsFile: string; defaultModel: string };
};

function value(env: Record<string, string | undefined>, name: string): string | undefined {
  const raw = env[name];
  return raw === undefined || raw === "" ? undefined : raw;
}

function required(env: Record<string, string | undefined>, name: string): string {
  const found = value(env, name);
  if (found === undefined) throw new Error(`missing environment variable ${name}`);
  return found;
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  return {
    executable: required(env, "LOFT_CLAUDE_EXECUTABLE"),
    workspace: value(env, "LOFT_WORKSPACE") ?? process.cwd(),
    env: { ...env, CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1" },
    ...(value(env, "LOFT_GATEWAY_KEY") === undefined
      ? {}
      : { gateway: { modelsFile: required(env, "LOFT_MODELS_FILE"), defaultModel: value(env, "LOFT_DEFAULT_MODEL") ?? "" } }),
  };
}
