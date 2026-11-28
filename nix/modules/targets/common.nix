{ config, lib, ... }:

let
  cfg = config.services.loftbox.deploy;
in
{
  options.services.loftbox.deploy = {
    sshKeys = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      description = "Operator SSH public keys for root.";
    };
    sshAllowFrom = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ ];
      description = "CIDRs allowed to reach SSH; empty closes port 22.";
    };
  };

  config = {
    assertions = [
      {
        assertion = cfg.sshKeys != [ ];
        message = "services.loftbox.deploy.sshKeys is empty: root would have no authorized key, PasswordAuthentication is off, and the machine would be unreachable after the first install with no way back over SSH. Set at least one operator public key.";
      }
    ];

    system.stateVersion = "26.05";
    services.openssh = {
      enable = true;
      openFirewall = false;
      settings = {
        PasswordAuthentication = false;
        KbdInteractiveAuthentication = false;
        PermitRootLogin = "prohibit-password";
      };
    };
    users.users.root.openssh.authorizedKeys.keys = cfg.sshKeys;
    networking.firewall.extraInputRules = lib.concatMapStrings (cidr: ''
      ${if lib.hasInfix ":" cidr then "ip6" else "ip"} saddr ${cidr} tcp dport 22 accept
    '') cfg.sshAllowFrom;
    nix.settings.experimental-features = [ "nix-command" "flakes" ];
  };
}
