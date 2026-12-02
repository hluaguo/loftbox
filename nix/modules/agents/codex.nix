{ lib, pkgs, ... }:

let
  codexCli = pkgs.callPackage ../../packages/codex-cli.nix { };
  loftCodex = pkgs.callPackage ../../packages/loft-codex.nix { codex-cli = codexCli; };
in
{
  services.loftbox.guest.agents.codex = {
    label = "Codex";
    package = loftCodex;
    command = [ "loft-codex" ];
    env = { };
    userEnv = { };
    signIn = lib.mkDefault "gateway";
    signInHosts = [
      "api.openai.com"
      "auth.openai.com"
      "chatgpt.com"
    ];
  };
}
