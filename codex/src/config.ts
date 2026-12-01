import path from "node:path";

export type Config = {
  executable: string;
  workspace: string;
  env: NodeJS.ProcessEnv;
  gateway?: { url: string; modelsFile: string; defaultModel: string };
};

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`missing environment variable ${name}`);
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  required(env, "HOME");
  const childEnv = { ...env };
  delete childEnv["CODEX_HOME"];
  const gateway = env["LOFT_GATEWAY_KEY"] ? {
    url: required(env, "LOFT_GATEWAY_URL").replace(/\/+$/, "") + "/v1",
    modelsFile: required(env, "LOFT_MODELS_FILE"),
    defaultModel: env["LOFT_DEFAULT_MODEL"] ?? "",
  } : undefined;
  return {
    executable: required(env, "LOFT_CODEX_EXECUTABLE"),
    workspace: path.resolve(env["LOFT_WORKSPACE"] ?? process.cwd()),
    env: childEnv,
    gateway,
  };
}

export function appServerArgs(config: Config): string[] {
  const args = ["app-server", "-c", "check_for_update_on_startup=false", "-c", "features.in_app_updates=false", "-c", 'cli_auth_credentials_store="file"'];
  if (config.gateway) {
    args.push(
      "-c", 'model_provider="loftbox"',
      "-c", 'model_providers.loftbox.name="Loftbox"',
      "-c", `model_providers.loftbox.base_url=${JSON.stringify(config.gateway.url)}`,
      "-c", 'model_providers.loftbox.env_key="LOFT_GATEWAY_KEY"',
      "-c", 'model_providers.loftbox.wire_api="responses"',
      "-c", "model_providers.loftbox.requires_openai_auth=false",
      "-c", 'web_search="disabled"',
      "-c", "analytics.enabled=false",
      "-c", "features.multi_agent=false",
    );
  } else {
    args.push("-c", 'model_provider="openai"');
  }
  return args;
}
