{ disko }:
{ config, lib, ... }:

let
  cfg = config.services.loftbox.deploy;
  espSize = "1G";
  generationMiB = 40;
  generationLimit = 10;
  espMiB =
    let
      m = builtins.match "([0-9]+)([MG])" espSize;
    in
    if m == null then
      -1
    else
      lib.toInt (builtins.elemAt m 0) * (if builtins.elemAt m 1 == "G" then 1024 else 1);
  configuredLimit = config.boot.loader.systemd-boot.configurationLimit;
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
    assertions = [
      {
        assertion =
          espMiB > 0 && configuredLimit != null && configuredLimit * generationMiB <= espMiB;
        message = "services.loftbox.deploy: boot.loader.systemd-boot.configurationLimit is ${toString configuredLimit} and every generation costs about ${toString generationMiB} MiB in the ESP (a kernel plus its initrd), against an ESP of ${espSize} (${toString espMiB} MiB). Set the limit so limit x ${toString generationMiB} <= ${toString espMiB}, or enlarge the ESP; null keeps every generation and fills it.";
      }
    ];

    boot.loader.systemd-boot.enable = true;
    boot.loader.systemd-boot.configurationLimit = lib.mkDefault generationLimit;
    boot.loader.efi.canTouchEfiVariables = true;
    boot.kernelModules = [ "kvm-intel" "kvm-amd" ];

    disko.devices.disk.main = {
      type = "disk";
      device = cfg.disk;
      content = {
        type = "gpt";
        partitions = {
          ESP = {
            size = espSize;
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
