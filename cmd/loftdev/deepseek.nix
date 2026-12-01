{ self }:
{ lib, pkgs, ... }:
let
  secretsDir = "/etc/loftbox/secrets";
  providerKey = "/run/loftdev/provider-deepseek";
in
{
  services.loftbox.gateway = {
    providers = [ "deepseek" ];
    defaultModels = [ "deepseek-flash" ];
  };

  systemd.services = {
    loftbox-gateway = {
      wantedBy = lib.mkForce [ ];
      serviceConfig.LoadCredential = lib.mkForce [
        "gateway-admin.token:${secretsDir}/gateway-admin.token"
        "egress-policy.token:${secretsDir}/egress-policy.token"
        "provider-deepseek:${providerKey}"
      ];
    };

    loftbox-portal.wantedBy = lib.mkForce [ ];

    loftdev-deepseek-models = {
      description = "Enable DeepSeek Flash for dev workspaces";
      requiredBy = [ "loftbox-portal.service" ];
      before = [ "loftbox-portal.service" ];
      requires = [ "loftbox-gateway.service" ];
      after = [ "loftbox-gateway.service" ];
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
        TimeoutStartSec = "60s";
        User = "loftbox-gateway";
        Group = "loftbox-gateway";
        NoNewPrivileges = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        PrivateTmp = true;
        PrivateDevices = true;
        RestrictAddressFamilies = [ "AF_INET" "AF_INET6" "AF_UNIX" ];
        LoadCredential = [ "gateway-admin.token:${secretsDir}/gateway-admin.token" ];
        ExecStart = "${lib.getExe self.packages.${pkgs.stdenv.hostPlatform.system}.loftdev} dev-deepseek-models";
      };
    };
  };
}
