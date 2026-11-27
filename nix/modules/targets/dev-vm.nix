{ pkgs, modulesPath, ... }:
{
  imports = [
    "${modulesPath}/virtualisation/qemu-vm.nix"
    ../../../examples/dev.nix
  ];

  system.stateVersion = "26.05";
  networking.hostName = "loftbox-dev";

  virtualisation = {
    memorySize = 12288;
    cores = 4;
    diskSize = 40960;
    qemu.options = [
      "-enable-kvm"
      "-cpu host"
    ];
    forwardPorts = [
      {
        from = "host";
        host.address = "127.0.0.1";
        host.port = 2222;
        guest.port = 22;
      }
      {
        from = "host";
        host.address = "127.0.0.1";
        host.port = 8080;
        guest.port = 8080;
      }
    ];
    sharedDirectories.loftdev = {
      source = "$LOFTDEV_SHARE";
      target = "/mnt/loftdev";
    };
  };

  systemd.services.loftdev-ssh-key = {
    description = "Install loftdev SSH authorized key";
    wantedBy = [ "sshd.service" ];
    before = [ "sshd.service" ];
    unitConfig.RequiresMountsFor = "/mnt/loftdev";
    serviceConfig = {
      Type = "oneshot";
      ExecStart = "${pkgs.coreutils}/bin/install -o root -g root -m 0600 /mnt/loftdev/authorized_keys /run/loftdev-authorized-keys";
    };
  };

  services.openssh = {
    enable = true;
    settings.PasswordAuthentication = false;
    authorizedKeysFiles = [ "/run/loftdev-authorized-keys" ];
  };

  networking.hosts."127.0.0.1" = [
    "portal.loftbox.localhost"
    "ws.loftbox.localhost"
  ];
  networking.firewall.allowedTCPPorts = [ 8080 ];
}
