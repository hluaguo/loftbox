{ pkgs, ... }:

let
  codexCli = pkgs.callPackage ../../nix/packages/codex-cli.nix { };
  loftCodex = pkgs.callPackage ../../nix/packages/loft-codex.nix { codex-cli = codexCli; };
in
{
  services.loftbox.guest.agents.codex = {
    label = "Codex";
    package = loftCodex;
    command = [ "loft-codex" ];
    env = { };
    userEnv = { };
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
