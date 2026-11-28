{ lib, pkgs, ... }:

let
  claudeCli = pkgs.runCommand "loftbox-claude-cli" {
    nativeBuildInputs = [ pkgs.makeWrapper ];
  } ''
    mkdir -p $out/bin
    makeWrapper ${lib.getExe pkgs.claude-code} $out/bin/claude \
      --add-flags "--disallowedTools WebSearch,WebFetch"
  '';
in
{
  nixpkgs.config.allowUnfreePredicate = pkg: builtins.elem (lib.getName pkg) [ "claude-code" ];

  services.loftbox.guest.agents.claude = {
    label = "Claude Code";
    package = pkgs.claude-agent-acp;
    command = [ "claude-agent-acp" ];
    env = {
      ANTHROPIC_BASE_URL = "\${LOFT_GATEWAY_URL}";
      ANTHROPIC_API_KEY = "\${LOFT_GATEWAY_KEY}";
      ANTHROPIC_MODEL = "\${LOFT_DEFAULT_MODEL}";
      CLAUDE_CODE_EXECUTABLE = "${claudeCli}/bin/claude";
      DISABLE_AUTOUPDATER = "1";
      DISABLE_TELEMETRY = "1";
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
      CLAUDE_CODE_ENABLE_TELEMETRY = "0";
    };
    userEnv = {
      CLAUDE_CODE_EXECUTABLE = lib.getExe pkgs.claude-code;
      DISABLE_AUTOUPDATER = "1";
    };
    policy = {
      tenants = "all";
      signIn = "gateway";
    };
    signInHosts = [
      "api.anthropic.com"
      "claude.ai"
      "console.anthropic.com"
      "platform.claude.com"
    ];
  };
}
