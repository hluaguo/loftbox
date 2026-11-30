{ lib, pkgs, ... }:

{
  nixpkgs.config.allowUnfreePredicate =
    pkg:
    builtins.elem (lib.getName pkg) [
      "claude-code"
      "loft-claude"
    ];

  services.loftbox.guest.agents.claude = {
    label = "Claude Code";
    package = pkgs.callPackage ../../nix/packages/loft-claude.nix { };
    command = [ "loft-claude" ];
    env = {
      ANTHROPIC_BASE_URL = "\${LOFT_GATEWAY_URL}";
      ANTHROPIC_API_KEY = "\${LOFT_GATEWAY_KEY}";
      ANTHROPIC_MODEL = "\${LOFT_DEFAULT_MODEL}";
      DISABLE_AUTOUPDATER = "1";
      DISABLE_TELEMETRY = "1";
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
      CLAUDE_CODE_ENABLE_TELEMETRY = "0";
    };
    userEnv = {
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
