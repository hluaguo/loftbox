{
  networking.hostName = "loftbox-google";

  services.loftbox = {
    enable = true;
    publicUrl = "https://loft.example.com";
    workspaceUrl = "https://ws.loft.example.com";
    tls.acme.email = "ops@example.com";
    hostMemMiB = 65536;

    oidc.providers.google = {
      preset = "google";
      clientId = "1234.apps.googleusercontent.com";
      allowDomains = [ "example.com" ];
      admins = [ "ops@example.com" ];
    };

    gateway = {
      providers = [
        "openai"
        "anthropic"
      ];
      defaultModels = [
        "gpt-6.2-sol"
        "claude-sonnet-4-5"
      ];
    };

    deploy = {
      disk = "/dev/disk/by-id/nvme-example-disk";
      sshKeys = [ "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleExampleExampleExampleExampleExample ops@example.com" ];
      sshAllowFrom = [ "203.0.113.0/24" ];
    };
  };
}
