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
    policy = {
      tenants = mkOption {
        type = types.either (types.enum [
          "all"
          "none"
        ]) (types.listOf types.str);
        default = "all";
      };
      signIn = mkOption {
        type = types.enum [
          "gateway"
          "user"
        ];
        default = "gateway";
      };
    };
    signInHosts = mkOption {
      type = types.listOf types.str;
      default = [ ];
    };
  };
}
