{ lib }:
lib.mkOption {
  default = { };
  description = "Stdio MCP connectors offered to every workspace. Keep credentials outside Nix.";
  type = lib.types.attrsOf (
    lib.types.submodule {
      options = {
        command = lib.mkOption {
          type = lib.types.strMatching "/.+";
          description = "Absolute path to the connector executable in the guest.";
        };
        args = lib.mkOption {
          type = lib.types.listOf lib.types.str;
          default = [ ];
        };
        loginUrl = lib.mkOption {
          type = lib.types.nullOr (lib.types.strMatching "https://[^[:space:]]+");
          default = null;
          description = "Optional provider page for account setup.";
        };
      };
    }
  );
}
