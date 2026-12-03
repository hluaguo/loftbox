{ lib, pkgs, ... }:
{
  services.loftbox = {
    capacity = lib.mkForce 1;
    guest.agents = lib.mkForce { loft.label = "Loft"; };
    gateway = {
      providers = [ "deepseek" ];
      defaultModels = [ "deepseek-flash" ];
      defaultBudgetUsd = 2;
    };
  };

  # Runtime-only input from loftdev's ignored shared directory, never a Nix path.
  systemd.services.loftdev-deepseek-key = {
    description = "Install the live smoke-test provider credential";
    requires = [ "loftbox-secrets.service" ];
    after = [ "loftbox-secrets.service" ];
    before = [ "loftbox-gateway.service" ];
    unitConfig.RequiresMountsFor = "/mnt/loftdev";
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      ExecStart = "${pkgs.coreutils}/bin/install -o root -g root -m 0600 /mnt/loftdev/deepseek.key /etc/loftbox/secrets/provider-deepseek";
    };
  };
  systemd.services.loftbox-gateway = {
    requires = [ "loftdev-deepseek-key.service" ];
    after = [ "loftdev-deepseek-key.service" ];
  };
}
