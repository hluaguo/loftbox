{
  networking.hostName = "loftbox-entra";

  services.loftbox = {
    enable = true;
    publicUrl = "https://loft.contoso.com";
    workspaceUrl = "https://ws.loft.contoso.com";
    tls.acme.email = "it@contoso.com";
    hostMemMiB = 131072;

    oidc.providers.entra = {
      preset = "microsoft";
      tenantId = "00000000-0000-0000-0000-000000000000";
      clientId = "11111111-1111-1111-1111-111111111111";
      allowGroups = [ "22222222-2222-2222-2222-222222222222" ];
      adminRole = "loftbox.admin";
    };

    gateway.providers = [ "anthropic" ];
    egress = {
      mode = "allowlist";
      rules = [
        {
          host = "*.github.com";
          action = "allow";
        }
        {
          host = "pypi.org";
          action = "allow";
        }
      ];
    };

    deploy = {
      disk = "/dev/disk/by-id/nvme-example-disk";
      sshKeys = [ "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleExampleExampleExampleExampleExample it@contoso.com" ];
      sshAllowFrom = [ "198.51.100.7/32" ];
    };
  };
}
