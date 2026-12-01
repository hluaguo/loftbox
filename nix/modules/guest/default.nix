{ self }:
{
  config,
  lib,
  options,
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
  tmpMiB = 1024;
  journalMiB = 256;
  maxSocketConnections = 4;
  desktopRun = "${run}/desktop";
  vncSocket = "${desktopRun}/vnc.sock";
  display = ":1";
  desktopEnv = {
    DISPLAY = display;
    XAUTHORITY = "${run}/xauthority";
  };
  cuaPort = 8000;
  cuaListen = [
    "--host"
    "127.0.0.1"
    "--port"
    (toString cuaPort)
  ];
  cuaOutputRule = "oif lo tcp dport ${toString cuaPort} meta skuid != ${toString uids.loftd} drop";

  agentNames = lib.sort builtins.lessThan (builtins.attrNames cfg.agents);
  agentEntries = lib.imap0 (idx: name: {
    inherit idx name;
    spec = cfg.agents.${name};
  }) agentNames;
  agentSockets = map (n: "loft-agent-${n}.socket") agentNames;
  authSockets = map (n: "loft-auth-${n}.socket") agentNames;
  guestSockets =
    [
      "loft-terminal"
      "loft-vault"
    ]
    ++ map (n: "loft-agent-${n}") agentNames
    ++ map (n: "loft-auth-${n}") agentNames;

  agentModule = import ../agent.nix { inherit lib loftPkgs; };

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

  socketConfined = builtins.removeAttrs confined [
    "Restart"
    "RestartSec"
  ];

  agentArgv =
    a:
    let
      bin = builtins.head a.command;
      exe = if lib.hasPrefix "/" bin then bin else "${a.package}/bin/${bin}";
    in
    [ exe ] ++ builtins.tail a.command;

  agentExecStart = a: lib.escapeShellArgs (agentArgv a);

  agentSocketUnit = description: name: listen: {
    inherit description;
    wantedBy = [ "multi-user.target" ];
    conflicts = [ "shutdown.target" ];
    requires = [ "loft-setup.service" ];
    after = [ "loft-setup.service" ];
    before = [
      "loftd.service"
      "shutdown.target"
    ];
    unitConfig = {
      DefaultDependencies = false;
      ConditionPathExists = "${run}/agents/${name}.env";
    };
    socketConfig = {
      ListenStream = listen;
      Accept = true;
      MaxConnections = maxSocketConnections;
      SocketUser = "loftd";
      SocketGroup = "loftd";
      SocketMode = "0600";
    };
  };

  agentServiceUnit = e: description: execStart: {
    inherit description;
    requires = [ "loft-setup.service" ];
    after = [ "loft-setup.service" ];
    path = [
      e.spec.package
      loftPkgs.loftd
      pkgs.bash
      pkgs.coreutils
      pkgs.findutils
      pkgs.gnugrep
      pkgs.gnused
    ]
    ++ cfg.packages;
    serviceConfig = socketConfined // {
      User = "agent-${e.name}";
      Group = "agent-${e.name}";
      SupplementaryGroups = [ "loftws" ];
      UMask = "0007";
      EnvironmentFile = "${run}/agents/${e.name}.env";
      WorkingDirectory = "${state}/workspace";
      StandardInput = "socket";
      StandardOutput = "socket";
      StandardError = "journal";
      ExecStart = execStart;
      ReadWritePaths = [
        "${state}/workspace"
        "${state}/agents/${e.name}"
        "-${run}/vault/${e.name}"
      ];
      InaccessiblePaths = [
        "/etc/loft"
        "-${desktopRun}"
        "${state}/sessions"
        "${state}/terminal"
        "${state}/vault"
      ];
    };
  };

  desktopUnit =
    {
      description,
      exec,
      extra ? { },
    }:
    {
      inherit description;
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
    defaultAgent = mkOption {
      type = types.str;
      default = "loft";
    };
    connectors = import ../connectors.nix { inherit lib; };
    agents = mkOption {
      type = types.attrsOf agentModule;
      default = { };
    };
  };

  config = {
    services.loftbox.guest.agents.loft = {
      label = lib.mkDefault "Loft";
      package = lib.mkDefault loftPkgs.loft-agent;
      command = lib.mkDefault [
        "loft-agent"
        "acp"
      ];
      env = lib.mkDefault { };
      policy = {
        tenants = lib.mkDefault "all";
        signIn = lib.mkDefault "gateway";
      };
      signInHosts = lib.mkDefault [ ];
    };

    assertions = [
      {
        assertion = lib.all (name: name != "computer" && name != "loft-office" && builtins.match "[a-zA-Z0-9_-]+" name != null) (builtins.attrNames cfg.connectors);
        message = "Connector names must use letters, digits, hyphens or underscores. The computer and loft-office names are reserved.";
      }
      {
        assertion = !(config.systemd.services.loftd.serviceConfig.RestrictSUIDSGID or false);
        message = "loftd confines file access with openat2, which systemd's RestrictSUIDSGID= seccomp filter turns into ENOSYS.";
      }
      {
        assertion =
          let
            table = config.networking.nftables.tables.loft.content;
            parts = lib.splitString cuaOutputRule table;
            before = lib.last (lib.splitString "chain output {" (builtins.head parts));
            exec = config.systemd.services.loft-computer-cua.serviceConfig.ExecStart;
          in
          lib.length parts == 2
          && !(lib.hasInfix "ct state established,related accept" before)
          && lib.all (arg: lib.hasInfix arg exec) [
            "--host"
            "127.0.0.1"
            "--port"
            (toString cuaPort)
          ];
        message = "Only loftd may reach the Cua server: the guest's output chain must drop every other user's connection to ${toString cuaPort} before the conntrack shortcut, and the server must listen on 127.0.0.1 there.";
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
      {
        assertion = lib.all (
          name:
          builtins.match "[a-z][a-z0-9-]{0,15}" name != null
          && name != "guest"
          && name != "terminal"
        ) agentNames;
        message = "Guest agent names must match [a-z][a-z0-9-]{0,15} and not be guest or terminal.";
      }
      {
        assertion = !lib.any (opt: builtins.hasAttr opt config.systemd.services."loft-vault@".serviceConfig) [
          "PrivateTmp"
          "PrivateMounts"
          "PrivateDevices"
          "ProtectSystem"
          "ProtectHome"
          "ReadOnlyPaths"
          "ReadWritePaths"
          "InaccessiblePaths"
          "TemporaryFileSystem"
          "BindPaths"
          "MountFlags"
        ];
        message = "loft-vault@ mounts the vault for the whole guest, so it must not get a mount namespace of its own.";
      }
      {
        assertion = lib.all (
          name:
          let
            connections = config.systemd.sockets.${name}.socketConfig.MaxConnections or 0;
          in
          connections != null && connections > 0
        ) guestSockets;
        message = "Every guest socket has Accept=yes, so each connection it accepts is a process holding guest RAM; set socketConfig.MaxConnections on loft-terminal, loft-vault, loft-agent-<name> and loft-auth-<name>.";
      }
      {
        assertion = !(lib.hasInfix "%" (toString config.boot.tmp.tmpfsSize));
        message = "boot.tmp.tmpfsSize must be an absolute size: /tmp is tmpfs on guest RAM, so a percentage cap grows with the memory it competes for.";
      }
      {
        assertion = !(options ? microvm.mem) || (tmpMiB + journalMiB) * 2 <= config.microvm.mem;
        message = "The /tmp and journal caps in nix/modules/guest/default.nix claim more than half of guest.memMiB; raise services.loftbox.guest.memMiB or lower boot.tmp.tmpfsSize.";
      }
      {
        assertion = cfg.agents != { } -> builtins.hasAttr cfg.defaultAgent cfg.agents;
        message = "services.loftbox.guest.defaultAgent must name one of services.loftbox.guest.agents.";
      }
      {
        assertion = lib.all (
          a:
          a.userEnv == null
          || !lib.any (
            v: lib.hasInfix "\${LOFT_GATEWAY_" v || lib.hasInfix "\${LOFT_DEFAULT_MODEL}" v
          ) (lib.attrValues a.userEnv)
        ) (lib.attrValues cfg.agents);
        message = "services.loftbox.guest.agents.<name>.userEnv is for user sign-in and must not reference the gateway.";
      }
      {
        assertion = lib.all (a: a.command != [ ]) (lib.attrValues cfg.agents);
        message = "Every configured guest agent must have a non-empty command.";
      }
      {
        assertion = lib.all (
          name: (config.systemd.sockets.${name}.unitConfig.DefaultDependencies or true) == false
        ) (
          [
            "loft-terminal"
            "loft-vault"
          ]
          ++ map (name: "loft-agent-${name}") agentNames
          ++ map (name: "loft-auth-${name}") agentNames
        );
        message = "Guest agent and terminal sockets must disable DefaultDependencies so they do not cycle with loft-setup.service through sockets.target.";
      }
    ];

    system.stateVersion = "26.05";
    networking.hostName = "loft";

    boot.tmp.useTmpfs = true;
    boot.tmp.tmpfsSize = "${toString tmpMiB}M";
    boot.kernelModules = [
      "dm_crypt"
      "loop"
    ];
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
    services.journald.extraConfig = ''
      RuntimeMaxUse=${toString journalMiB}M
    '';
    services.logrotate.enable = false;
    documentation.enable = false;
    nix.enable = false;

    users.mutableUsers = false;
    users.allowNoPasswordLogin = true;
    users.groups =
      {
        loftd.gid = uids.loftd;
        loft.gid = uids.loft;
        computer.gid = uids.computer;
        loftws.gid = 910;
        loftvnc.gid = 911;
      }
      // lib.listToAttrs (
        map (e: {
          name = "agent-${e.name}";
          value.gid = 920 + e.idx;
        }) agentEntries
      );

    users.users =
      {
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
          home = "${state}/terminal";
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
      }
      // lib.listToAttrs (
        map (e: {
          name = "agent-${e.name}";
          value = {
            isSystemUser = true;
            uid = 920 + e.idx;
            group = "agent-${e.name}";
            extraGroups = [ "loftws" ];
            home = "${state}/agents/${e.name}";
          };
        }) agentEntries
      );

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
          ${cuaOutputRule}
          ct state established,related accept
          oif lo accept
          ip daddr 10.77.0.0/16 ip daddr & 0.0.0.255 == 0.0.0.1 tcp dport { 80, 3128 } accept
        }
      '';
    };

    environment.systemPackages = cfg.packages;
    environment.etc."loft-guest/agents.json".text = builtins.toJSON {
      inherit (cfg) defaultAgent;
      agents = lib.mapAttrs (
        _: a:
        {
          inherit (a) label env;
        }
        // lib.optionalAttrs (a.userEnv != null) { inherit (a) userEnv; }
      ) cfg.agents;
    };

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

    systemd.paths.loft-computer = {
      wantedBy = [ "multi-user.target" ];
      pathConfig = {
        PathExists = "${run}/computer-wake/request";
        Unit = "loft-computer.target";
      };
    };

    systemd.targets.loft-computer.requires = [
      "loft-desktop-wm.service"
      "loft-desktop-browser.service"
      "loft-computer-cua.service"
    ];

    systemd.sockets =
      {
        loft-terminal = {
          description = "Loftbox workspace terminal socket";
          wantedBy = [ "multi-user.target" ];
          conflicts = [ "shutdown.target" ];
          requires = [ "loft-setup.service" ];
          after = [ "loft-setup.service" ];
          before = [
            "loftd.service"
            "shutdown.target"
          ];
          unitConfig.DefaultDependencies = false;
          socketConfig = {
            ListenStream = "${run}/terminal.sock";
            Accept = true;
            MaxConnections = maxSocketConnections;
            SocketUser = "loftd";
            SocketGroup = "loftd";
            SocketMode = "0600";
          };
        };
        loft-vault = {
          description = "Loftbox vault helper socket";
          wantedBy = [ "multi-user.target" ];
          conflicts = [ "shutdown.target" ];
          requires = [ "loft-setup.service" ];
          after = [ "loft-setup.service" ];
          before = [
            "loftd.service"
            "shutdown.target"
          ];
          unitConfig.DefaultDependencies = false;
          socketConfig = {
            ListenStream = "${run}/vault.sock";
            Accept = true;
            SocketUser = "loftd";
            SocketGroup = "loftd";
            SocketMode = "0600";
            MaxConnections = maxSocketConnections;
          };
        };
      }
      // lib.listToAttrs (
        lib.concatMap (name: [
          {
            name = "loft-agent-${name}";
            value = agentSocketUnit "Loftbox ACP socket for ${name}" name "${run}/agents/${name}.sock";
          }
          {
            name = "loft-auth-${name}";
            value = agentSocketUnit "Loftbox sign-in terminal socket for ${name}" name "${run}/auth/${name}.sock";
          }
        ]) agentNames
      );

    systemd.services =
      {
        loft-setup = {
          description = "Bind this guest to its tenant from /etc/loft";
          wantedBy = [ "multi-user.target" ];
          before = [
            "systemd-networkd.service"
            "loftd.service"
            "loft-desktop.service"
            "loft-terminal.socket"
            "loft-vault.socket"
          ]
          ++ agentSockets
          ++ authSockets;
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
          wants = [
            "loft-terminal.socket"
            "loft-vault.socket"
          ]
          ++ agentSockets
          ++ authSockets;
          requires = [ "loft-setup.service" ];
          after = [
            "loft-setup.service"
            "systemd-networkd.service"
            "loft-terminal.socket"
            "loft-vault.socket"
          ]
          ++ agentSockets
          ++ authSockets;
          serviceConfig = confined // {
            RuntimeDirectory = "loft/computer-wake";
            RuntimeDirectoryMode = "0700";
            RestrictSUIDSGID = false;
            User = "loftd";
            Group = "loftd";
            UMask = "0007";
            ExecStart = lib.escapeShellArgs [
              (lib.getExe' loftPkgs.loftd "loftd")
              "serve"
              "-computer-wake-dir"
              "${run}/computer-wake"
              "-connectors"
              (pkgs.writeText "loft-connectors.json" (builtins.toJSON (lib.mapAttrsToList (
                name: connector: connector // { inherit name; }
              ) cfg.connectors)))
              "-vnc"
              vncSocket
              "-term"
              "${run}/terminal.sock"
              "-sessions"
              "${state}/sessions"
              "-allow"
              (lib.concatStringsSep "," cfg.computer.allow)
            ];
            ReadWritePaths = [
              "${state}/workspace"
              "${state}/sessions"
              "${state}/actions.jsonl"
            ];
          };
        };

        loft-desktop = {
          description = "Loftbox desktop (Xvnc on a unix socket)";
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
              "-UseBlacklist"
              "0"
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
            UMask = "0007";
            StateDirectory = "loft/browser";
            StateDirectoryMode = "0700";
          };
        };

        loft-computer-cua = desktopUnit {
          description = "Cua computer server";
          exec = [ "${loftPkgs.cua-computer-server}/bin/cua-computer-server" ] ++ cuaListen;
          extra.Environment = [ "CUA_TELEMETRY=0" ];
        };

        "loft-vault@" = {
          description = "Loftbox vault helper";
          requires = [ "loft-setup.service" ];
          after = [ "loft-setup.service" ];
          path = [
            pkgs.cryptsetup
            pkgs.e2fsprogs
          ];
          serviceConfig = {
            User = "root";
            StandardInput = "socket";
            StandardOutput = "socket";
            StandardError = "journal";
            NoNewPrivileges = true;
            ExecStart = lib.escapeShellArgs [
              (lib.getExe' loftPkgs.loftd "loftd")
              "vault"
            ];
          };
        };

        "loft-terminal@" = {
          description = "Loftbox workspace terminal";
          requires = [ "loft-setup.service" ];
          after = [ "loft-setup.service" ];
          path = [
            pkgs.bashInteractive
            pkgs.coreutils
            pkgs.findutils
            pkgs.gnugrep
            pkgs.gnused
            loftPkgs.loftd
          ]
          ++ cfg.packages;
          serviceConfig = socketConfined // {
            User = "loft";
            Group = "loft";
            SupplementaryGroups = [ "loftws" ];
            UMask = "0007";
            EnvironmentFile = "${run}/terminal.env";
            WorkingDirectory = "${state}/workspace";
            StandardInput = "socket";
            StandardOutput = "socket";
            StandardError = "journal";
            ExecStart = lib.escapeShellArgs [
              (lib.getExe' loftPkgs.loftd "loftd")
              "pty"
              "-shell"
              "${pkgs.bashInteractive}/bin/bash"
            ];
            ReadWritePaths = [
              "${state}/workspace"
              "${state}/terminal"
            ];
            InaccessiblePaths = [
              "/etc/loft"
              "-${desktopRun}"
              "${state}/sessions"
              "${state}/agents"
              "${state}/vault"
              "${run}/vault"
            ];
          };
        };
      }
      // lib.listToAttrs (
        lib.concatMap (e: [
          {
            name = "loft-agent-${e.name}@";
            value = agentServiceUnit e "Loftbox ACP agent (${e.name})" (agentExecStart e.spec);
          }
          {
            name = "loft-auth-${e.name}@";
            value = agentServiceUnit e "Loftbox sign-in terminal (${e.name})" (
              lib.escapeShellArgs (
                [
                  (lib.getExe' loftPkgs.loftd "loftd")
                  "pty"
                  "-exec"
                  "--"
                ]
                ++ agentArgv e.spec
              )
            );
          }
        ]) agentEntries
      );
  };
}
