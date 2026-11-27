{ disko }:
{ config, lib, ... }:

let
  cfg = config.services.loftbox.deploy;
in
{
  imports = [
    disko.nixosModules.disko
    ./common.nix
  ];

  options.services.loftbox.deploy.disk = lib.mkOption {
    type = lib.types.strMatching "/dev/disk/by-id/.+";
    description = "The one disk Loftbox installs onto, named by id.";
  };

  config = {
    boot.loader.systemd-boot.enable = true;
    boot.loader.efi.canTouchEfiVariables = true;
    boot.kernelModules = [ "kvm-intel" "kvm-amd" ];

    disko.devices.disk.main = {
      type = "disk";
      device = cfg.disk;
      content = {
        type = "gpt";
        partitions = {
          ESP = {
            size = "1G";
            type = "EF00";
            content = {
              type = "filesystem";
              format = "vfat";
              mountpoint = "/boot";
              mountOptions = [ "umask=0077" ];
            };
          };
          root = {
            size = "64G";
            content = {
              type = "filesystem";
              format = "ext4";
              mountpoint = "/";
              extraArgs = [ "-L" "nixos" ];
            };
          };
          data = {
            size = "100%";
            content = {
              type = "filesystem";
              format = "ext4";
              mountpoint = "/var/lib/loftbox";
              extraArgs = [ "-L" "loftbox-data" ];
            };
          };
        };
      };
    };
  };
}
