{ lib, loftPkgs }:

let
  inherit (lib) mkOption types;
in
types.submodule {
  options = {
    label = mkOption {
      type = types.str;
    };
    package = mkOption {
      type = types.package;
      default = loftPkgs.loft-agent;
    };
    command = mkOption {
      type = types.listOf types.str;
      default = [
        "loft-agent"
        "acp"
      ];
    };
    env = mkOption {
      type = types.attrsOf types.str;
      default = { };
    };
    userEnv = mkOption {
      type = types.nullOr (types.attrsOf types.str);
      default = null;
    };
    signIn = mkOption {
      type = types.enum [
        "gateway"
        "user"
      ];
      default = "gateway";
      description = "gateway: the agent uses the operator's models through the gateway. user: each person signs in with their own subscription.";
    };
    signInHosts = mkOption {
      type = types.listOf types.str;
      default = [ ];
    };
  };
}
