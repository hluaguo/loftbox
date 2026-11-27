{ self }:
{
  config,
  lib,
  pkgs,
  ...
}:

let
  inherit (lib) mkOption types;
  cfg = config.services.loftbox.guest;
  slotLib = import ../slots.nix { inherit lib; };
  loftPkgs = self.packages.${pkgs.stdenv.hostPlatform.system};
  uids = {
    loftd = 901;
    loft = 902;
    computer = 903;
  };
  run = "/run/loft";
  state = "/var/lib/loft";
  desktopRun = "${run}/desktop";
  vncSocket = "${desktopRun}/vnc.sock";
  display = ":1";
  desktopEnv = {
    DISPLAY = display;
    XAUTHORITY = "${run}/xauthority";
  };

  confined = {
    NoNewPrivileges = true;
    ProtectSystem = "strict";
    ProtectHome = true;
    PrivateTmp = true;
    ProtectKernelTunables = true;
    ProtectKernelModules = true;
    ProtectControlGroups = true;
    RestrictSUIDSGID = true;
    LockPersonality = true;
    Restart = "always";
    RestartSec = 1;
  };

  desktopUnit =
    {
      description,
      exec,
      extra ? { },
    }:
    {
      inherit description;
      wantedBy = [ "multi-user.target" ];
      after = [ "loft-desktop.service" ];
      bindsTo = [ "loft-desktop.service" ];
      environment = desktopEnv;
      serviceConfig = {
        User = "computer";
        Group = "computer";
        SupplementaryGroups = [ "loftws" ];
        ExecStart = lib.escapeShellArgs exec;
        Restart = "always";
        RestartSec = 1;
        NoNewPrivileges = true;
        ProtectHome = true;
      }
      // extra;
    };
in
{
  options.services.loftbox.guest = {
    packages = mkOption {
      type = types.listOf types.package;
      default = with pkgs; [
        git
        curl
        python3
        ripgrep
        jq
      ];
    };
    computer.allow = mkOption {
      type = types.listOf (
        types.enum [
          "observe"
          "input"
          "exec"
          "fs"
        ]
      );
      default = [
        "observe"
        "input"
      ];
    };
    agent = {
      package = mkOption {
        type = types.package;
        default = loftPkgs.loft-agent;
      };
      command = mkOption {
        type = types.listOf types.str;
        default = [
          "loft-agent"
          "serve"
          "--listen"
          "127.0.0.1:3081"
        ];
      };
    };
  };

  config = {
    assertions = [
      {
        assertion = !(config.systemd.services.loftd.serviceConfig.RestrictSUIDSGID or false);
        message = "loftd confines file access with openat2, which systemd's RestrictSUIDSGID= seccomp filter turns into ENOSYS.";
      }
      {
        assertion = lib.all (unit: !(config.systemd.services.${unit}.serviceConfig.PrivateTmp or false)) [
          "loft-desktop"
          "loft-desktop-wm"
          "loft-desktop-browser"
          "loft-computer-cua"
        ];
        message = "Desktop X clients must share /tmp with Xvnc, which runs with -nolisten local.";
      }
    ];

    system.stateVersion = "26.05";
    networking.hostName = "loft";

    boot.tmp.useTmpfs = true;
    boot.initrd.availableKernelModules = [
      "9p"
      "9pnet_virtio"
    ];
    fileSystems = {
      "${state}" = {
        device = "/dev/disk/by-label/loft-state";
        fsType = "ext4";
        options = [
          "nosuid"
          "nodev"
        ];
      };
      "/etc/loft" = {
        device = "loft-config";
        fsType = "9p";
        options = [
          "trans=virtio"
          "version=9p2000.L"
          "ro"
          "msize=262144"
        ];
      };
    };
    services.journald.storage = "volatile";
    services.logrotate.enable = false;
    documentation.enable = false;
    nix.enable = false;

    users.mutableUsers = false;
    users.allowNoPasswordLogin = true;
    users.groups = {
      loftd.gid = uids.loftd;
      loft.gid = uids.loft;
      computer.gid = uids.computer;
      loftws.gid = 910;
      loftvnc.gid = 911;
    };
    users.users = {
      loftd = {
        isSystemUser = true;
        uid = uids.loftd;
        group = "loftd";
        extraGroups = [
          "loftws"
          "loftvnc"
        ];
      };
      loft = {
        isSystemUser = true;
        uid = uids.loft;
        group = "loft";
        extraGroups = [ "loftws" ];
        home = "${state}/agent";
      };
      computer = {
        isSystemUser = true;
        uid = uids.computer;
        group = "computer";
        extraGroups = [
          "loftws"
          "loftvnc"
        ];
        home = "${state}/browser";
      };
    };

    networking.useDHCP = false;
    networking.useNetworkd = true;
    networking.nameservers = [ ];
    services.resolved.enable = false;
    systemd.network.networks."10-slirp" = {
      matchConfig.MACAddress = slotLib.slirpMac;
      address = [ "10.0.2.15/24" ];
      networkConfig = {
        DHCP = "no";
        LinkLocalAddressing = "no";
        IPv6AcceptRA = false;
      };
      linkConfig.RequiredForOnline = "no";
    };

    networking.firewall.enable = false;
    networking.nftables.enable = true;
    networking.nftables.tables.loft = {
      family = "inet";
      content = ''
        chain input {
          type filter hook input priority filter; policy drop;
          ct state established,related accept
          iif lo accept
          ip saddr 10.0.2.2 ip daddr 10.0.2.15 tcp dport 3080 accept
        }
        chain output {
          type filter hook output priority filter; policy drop;
          ct state established,related accept
          oif lo tcp dport { 3081, 8000 } meta skuid != ${toString uids.loftd} drop
          oif lo accept
          ip daddr 10.77.0.0/16 ip daddr & 0.0.0.255 == 0.0.0.1 tcp dport { 80, 3128 } accept
        }
      '';
    };

    environment.systemPackages = cfg.packages;

    programs.chromium = {
      enable = true;
      extraOpts = {
        EncryptedClientHelloEnabled = false;
        ProxyMode = "fixed_servers";
        ProxyServer = "http://gateway.internal:3128";
        ProxyBypassList = "localhost;127.0.0.1";
        DownloadDirectory = "${state}/workspace/Downloads";
        PromptForDownloadLocation = false;
        MetricsReportingEnabled = false;
        BrowserSignin = 0;
        SyncDisabled = true;
        PasswordManagerEnabled = false;
        DefaultBrowserSettingEnabled = false;
      };
    };

    systemd.services = {
      loft-setup = {
        description = "Bind this guest to its tenant from /etc/loft";
        wantedBy = [ "multi-user.target" ];
        before = [
          "systemd-networkd.service"
          "loftd.service"
          "loft-agent.service"
          "loft-desktop.service"
        ];
        unitConfig.RequiresMountsFor = [
          "/etc/loft"
          state
        ];
        serviceConfig = {
          Type = "oneshot";
          RemainAfterExit = true;
          ExecStart = "${lib.getExe' loftPkgs.loftd "loftd"} setup";
        };
      };

      loftd = {
        description = "Loftbox guest daemon";
        wantedBy = [ "multi-user.target" ];
        requires = [ "loft-setup.service" ];
        after = [
          "loft-setup.service"
          "systemd-networkd.service"
        ];
        serviceConfig = confined // {
          RestrictSUIDSGID = false;
          User = "loftd";
          Group = "loftd";
          ExecStart = lib.escapeShellArgs [
            (lib.getExe' loftPkgs.loftd "loftd")
            "serve"
            "-vnc"
            vncSocket
            "-allow"
            (lib.concatStringsSep "," cfg.computer.allow)
          ];
          ReadWritePaths = [ state ];
        };
      };

      loft-desktop = {
        description = "Loftbox desktop (Xvnc on a unix socket)";
        wantedBy = [ "multi-user.target" ];
        requires = [ "loft-setup.service" ];
        after = [ "loft-setup.service" ];
        serviceConfig = {
          User = "computer";
          Group = "loftvnc";
          RuntimeDirectory = "loft/desktop";
          RuntimeDirectoryMode = "0750";
          ExecStart = lib.escapeShellArgs [
            "${pkgs.tigervnc}/bin/Xvnc"
            display
            "-nolisten"
            "tcp"
            "-nolisten"
            "local"
            "-rfbunixpath"
            vncSocket
            "-rfbunixmode"
            "0660"
            "-SecurityTypes"
            "None"
            "-auth"
            "${run}/xauthority"
            "-geometry"
            "1280x800"
            "-depth"
            "24"
          ];
          Restart = "always";
          RestartSec = 1;
          NoNewPrivileges = true;
        };
      };

      loft-desktop-wm = desktopUnit {
        description = "Loftbox desktop window manager";
        exec = [ "${pkgs.openbox}/bin/openbox" ];
      };

      loft-desktop-browser = desktopUnit {
        description = "Loftbox desktop browser";
        exec = [
          "${pkgs.chromium}/bin/chromium"
          "--no-first-run"
          "--no-default-browser-check"
          "--disable-gpu"
          "--user-data-dir=${state}/browser/profile"
          "--start-maximized"
        ];
        extra = {
          StateDirectory = "loft/browser";
          StateDirectoryMode = "0700";
        };
      };

      loft-computer-cua = desktopUnit {
        description = "Cua computer server";
        exec = [
          "${loftPkgs.cua-computer-server}/bin/cua-computer-server"
          "--host"
          "127.0.0.1"
          "--port"
          "8000"
        ];
        extra.Environment = [ "CUA_TELEMETRY=0" ];
      };

      loft-agent = {
        description = "Loftbox agent";
        wantedBy = [ "multi-user.target" ];
        requires = [ "loft-setup.service" ];
        after = [
          "loft-setup.service"
          "loftd.service"
        ];
        path = [
          cfg.agent.package
          pkgs.bash
          pkgs.coreutils
        ]
        ++ cfg.packages;
        serviceConfig = confined // {
          User = "loft";
          Group = "loft";
          SupplementaryGroups = [ "loftws" ];
          EnvironmentFile = "${run}/agent.env";
          WorkingDirectory = "${state}/workspace";
          ExecStart = lib.escapeShellArgs (
            [ "${cfg.agent.package}/bin/${builtins.head cfg.agent.command}" ] ++ builtins.tail cfg.agent.command
          );
          ReadWritePaths = [
            "${state}/workspace"
            "${state}/agent"
          ];
          InaccessiblePaths = [
            "/etc/loft"
            "-${desktopRun}"
          ];
        };
      };
    };
  };
}
