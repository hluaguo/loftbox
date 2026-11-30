{ lib, pkgs, ... }:

let
  codexCli = pkgs.callPackage ../../nix/packages/codex-cli.nix { };
  codexAcpSrc = pkgs.fetchurl {
    url = "https://registry.npmjs.org/@agentclientprotocol/codex-acp/-/codex-acp-2.12.1.tgz";
    hash = "sha256-6wgj7RKFYZNiTdGuryk/T+Y9TUTvgmZqNaRWeSOYbM4=";
  };

  codexAcp = pkgs.stdenvNoCC.mkDerivation {
    pname = "codex-acp";
    version = "2.12.1";
    src = codexAcpSrc;
    nativeBuildInputs = [ pkgs.makeWrapper ];
    installPhase = ''
      runHook preInstall
      mkdir -p $out/lib/codex-acp $out/bin
      cp -r dist package.json $out/lib/codex-acp/
      makeWrapper ${lib.getExe pkgs.nodejs_24} $out/bin/codex-acp \
        --add-flags "$out/lib/codex-acp/dist/index.js" \
        --set-default CODEX_PATH ${lib.getExe codexCli}
      runHook postInstall
    '';
  };
in
{
  services.loftbox.guest.agents.codex = {
    label = "Codex";
    package = codexAcp;
    command = [ "codex-acp" ];
    env = {
      OPENAI_BASE_URL = "\${LOFT_GATEWAY_URL}/v1";
      OPENAI_API_KEY = "\${LOFT_GATEWAY_KEY}";
      CODEX_API_KEY = "\${LOFT_GATEWAY_KEY}";
      NO_BROWSER = "1";
      CODEX_CONFIG = builtins.toJSON {
        model = "\${LOFT_DEFAULT_MODEL}";
        model_provider = "loftbox";
        model_providers.loftbox = {
          name = "loftbox";
          base_url = "\${LOFT_GATEWAY_URL}/v1";
          env_key = "OPENAI_API_KEY";
          wire_api = "responses";
        };
        web_search = "disabled";
        check_for_update_on_startup = false;
        analytics.enabled = false;
        features = {
          multi_agent = false;
          in_app_updates = false;
        };
      };
    };
    userEnv = {
      CODEX_CONFIG = builtins.toJSON {
        cli_auth_credentials_store = "file";
        check_for_update_on_startup = false;
        features.in_app_updates = false;
      };
    };
    policy = {
      tenants = "all";
      signIn = "gateway";
    };
    signInHosts = [
      "api.openai.com"
      "auth.openai.com"
      "chatgpt.com"
    ];
  };
}
