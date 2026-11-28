{ self, microvm }:
{
  config,
  lib,
  pkgs,
  ...
}:

let
  inherit (lib)
    mkOption
    mkEnableOption
    mkIf
    types
    ;
  cfg = config.services.loftbox;
  slotLib = import ../slots.nix { inherit lib; };
  loftPkgs = self.packages.${pkgs.stdenv.hostPlatform.system};
  json = pkgs.formats.json { };

  stateDir = "/var/lib/loftbox";
  secretsDir = "/etc/loftbox/secrets";
  creds = unit: "/run/credentials/${unit}.service";
  slots = lib.genList (n: n) cfg.capacity;
  forSlots = f: lib.listToAttrs (map f slots);
  slotName = n: "loftbox-slot-${toString n}";
  slotConfig = n: "${stateDir}/slots/${toString n}/config";

  publicHost = slotLib.hostOf cfg.publicUrl;
  workspaceHost = slotLib.hostOf cfg.workspaceUrl;

  dexIssuer = "${cfg.publicUrl}/dex";
  dexClientSecretValue = "loftbox-dev-only";
  dexClientSecret = pkgs.writeText "loftbox-dex-dev-client-secret" dexClientSecretValue;
  dexPasswordHash = "$2a$10$hYV6FDRZozAvO37AcM7c.eybm9uVbnhxddo16XwmlZBJX5WKv1m0O";

  providerOptions =
    { name, ... }:
    {
      options = {
        preset = mkOption {
          type = types.enum [
            "google"
            "microsoft"
            "generic"
            "dex"
          ];
        };
        tenantId = mkOption {
          type = types.nullOr types.str;
          default = null;
          description = "Microsoft Entra directory id; the token's tid must equal it.";
        };
        issuer = mkOption {
          type = types.nullOr types.str;
          default = null;
        };
        clientId = mkOption { type = types.str; };
        clientSecretFile = mkOption {
          type = types.str;
          default = "${secretsDir}/oidc-${name}";
          description = "Read through LoadCredential; supplied with `loftdev secrets set oidc-${name}` or a sops-nix/agenix path.";
        };
        denyEmails = mkOption {
          type = types.listOf types.str;
          default = [ ];
        };
        allowEmails = mkOption {
          type = types.listOf types.str;
          default = [ ];
        };
        allowDomains = mkOption {
          type = types.listOf types.str;
          default = [ ];
        };
        allowGroups = mkOption {
          type = types.listOf types.str;
          default = [ ];
        };
        groupsClaim = mkOption {
          type = types.nullOr types.str;
          default = null;
        };
        admins = mkOption {
          type = types.listOf types.str;
          default = [ ];
        };
        adminGroups = mkOption {
          type = types.listOf types.str;
          default = [ ];
        };
        adminRole = mkOption {
          type = types.nullOr types.str;
          default = null;
        };
      };
    };

  providers =
    cfg.oidc.providers
    // lib.optionalAttrs cfg.dev.dex.enable {
      dex = {
        preset = "dex";
        tenantId = null;
        issuer = dexIssuer;
        clientId = "loftbox";
        clientSecretFile = toString dexClientSecret;
        denyEmails = [ ];
        allowEmails = [ ];
        allowDomains = [ "loftbox.test" ];
        allowGroups = [ ];
        groupsClaim = null;
        admins = [ "admin@loftbox.test" ];
        adminGroups = [ ];
        adminRole = null;
      };
    };

  fromSecretsDir = p: lib.hasPrefix "${secretsDir}/" p.clientSecretFile;

  credentialed = lib.filterAttrs (_: p: fromSecretsDir p) providers;

  portalProvider =
    name: p:
    lib.filterAttrs (_: v: v != null && v != [ ]) {
      inherit (p)
        preset
        tenantId
        issuer
        clientId
        denyEmails
        allowEmails
        allowDomains
        allowGroups
        groupsClaim
        admins
        adminGroups
        adminRole
        ;
      clientSecretFile = if fromSecretsDir p then "${creds "loftbox-portal"}/oidc-${name}" else p.clientSecretFile;
    };

  providerProblems = lib.concatLists (
    lib.mapAttrsToList (
      name: p:
      lib.optional (p.clientId == "") "oidc.providers.${name}.clientId is required"
      ++ lib.optional (p.preset == "microsoft" && p.tenantId == null) "oidc.providers.${name}.tenantId is required with preset microsoft"
      ++ lib.optional (
        p.preset == "microsoft" && (p.allowEmails != [ ] || p.allowDomains != [ ] || p.denyEmails != [ ])
      ) "oidc.providers.${name}: preset microsoft admits by groups or roles only; email rules are not allowed"
      ++ lib.optional (
        (p.preset == "generic" || p.preset == "dex") && p.issuer == null
      ) "oidc.providers.${name}.issuer is required with preset ${p.preset}"
    ) cfg.oidc.providers
  );

  portalConfig = json.generate "portal.json" {
    inherit (cfg) publicUrl workspaceUrl idleTimeout;
    listen = "127.0.0.1:8090";
    db = "${stateDir}/portal.db";
    inherit stateDir;
    gatewayControl = "http://127.0.0.1:3000";
    gatewayAdminTokenFile = "${creds "loftbox-portal"}/gateway-admin.token";
    egressIdentityKeyFile = "${creds "loftbox-portal"}/egress-identity.key";
    egressAudit = "${stateDir}/egress/audit.jsonl";
    inherit (cfg) capacity;
    stateMiB = cfg.guest.stateMiB;
    memMiB = cfg.guest.memMiB;
    slotOverheadMiB = cfg.guest.overheadMiB;
    readyTimeout = "120s";
    sessionTtl = "8h";
    defaultAgent = cfg.guest.defaultAgent;
    agents = lib.mapAttrs (_: a: {
      inherit (a) label signInHosts policy;
    }) cfg.guest.agents;
    providers = lib.mapAttrs portalProvider providers;
  };

  stubModels = map (api: {
    id = "stub-${api}";
    provider = "stub";
    inherit api;
    baseUrl = if api == "anthropic-messages" then "http://127.0.0.1:3010" else "http://127.0.0.1:3010/v1";
    cost = {
      input = 1;
      output = 2;
      cacheRead = 0.1;
      cacheWrite = 1.25;
    };
    contextWindow = 128000;
    maxTokens = 8192;
  }) [
    "openai-completions"
    "openai-responses"
    "anthropic-messages"
  ];

  gatewayProviders =
    map (name: { inherit name; }) cfg.gateway.providers
    ++ lib.optional cfg.dev.stubProvider.enable {
      name = "stub";
      keyless = true;
      models = stubModels;
    };

  gatewayConfig = json.generate "gateway.json" {
    db = "${stateDir}/gateway/gateway.db";
    control = "127.0.0.1:3000";
    requestRetentionDays = cfg.retentionDays;
    slots = cfg.capacity;
    secretsDir = creds "loftbox-gateway";
    adminTokenFile = "${creds "loftbox-gateway"}/gateway-admin.token";
    egressTokenFile = "${creds "loftbox-gateway"}/egress-policy.token";
    guestUrl = "http://gateway.internal";
    providers = gatewayProviders;
    defaults = {
      models = cfg.gateway.defaultModels ++ lib.optionals cfg.dev.stubProvider.enable (map (m: m.id) stubModels);
      budgetUsd = cfg.gateway.defaultBudgetUsd;
      budgetReset = cfg.gateway.budgetReset;
      rpm = cfg.gateway.rpm;
    };
    egress = {
      mode = cfg.egress.mode;
      rules = map (r: lib.filterAttrs (_: v: v != null) r) cfg.egress.rules;
    };
  };

  egressConfig = json.generate "egress.json" {
    slots = cfg.capacity;
    gatewayControl = "http://127.0.0.1:3000";
    tokenFile = "${creds "loftbox-egress"}/egress-policy.token";
    identityKeyFile = "${creds "loftbox-egress"}/egress-identity.key";
    audit = "${stateDir}/egress/audit.jsonl";
    slotsDir = "${stateDir}/slots";
  };

  hardening = {
    NoNewPrivileges = true;
    ProtectSystem = "strict";
    ProtectHome = true;
    PrivateTmp = true;
    PrivateDevices = true;
    ProtectKernelTunables = true;
    ProtectKernelModules = true;
    ProtectControlGroups = true;
    RestrictSUIDSGID = true;
    LockPersonality = true;
    RestrictNamespaces = true;
    SystemCallArchitectures = "native";
    RestrictAddressFamilies = [
      "AF_INET"
      "AF_INET6"
      "AF_UNIX"
    ];
    Restart = "on-failure";
    RestartSec = 2;
  };

  hostService =
    {
      description,
      command,
      user,
      credentials ? [ ],
      extra ? { },
      path ? [ ],
    }:
    {
      inherit description path;
      wantedBy = [ "multi-user.target" ];
      after = [
        "network.target"
        "loftbox-secrets.service"
      ];
      requires = [ "loftbox-secrets.service" ];
      serviceConfig = hardening // {
        User = user;
        Group = user;
        ExecStart = lib.escapeShellArgs command;
        LoadCredential = map (c: "${c}:${secretsDir}/${c}") credentials;
      } // extra;
    };

  agentType = import ../agent.nix { inherit lib loftPkgs; };

  guestSystem = import (pkgs.path + "/nixos/lib/eval-config.nix") {
    inherit pkgs;
    system = null;
    modules = [
      microvm.nixosModules.microvm
      self.nixosModules.guest
      {
        services.loftbox.guest = {
          inherit (cfg.guest) packages agents defaultAgent;
          computer.allow = cfg.guest.computer.allow;
        };
        microvm = {
          hypervisor = "qemu";
          inherit (cfg.guest) vcpu;
          mem = cfg.guest.memMiB;
          storeOnDisk = true;
          storeDiskType = "erofs";
          extraArgsScript = "${lib.getExe cfg.package} qemu-args -slots ${stateDir}/slots";
        };
      }
    ];
  };
in
{
  imports = [ microvm.nixosModules.host ];

  options.services.loftbox = {
    enable = mkEnableOption "the Loftbox host";

    package = mkOption {
      type = types.package;
      default = loftPkgs.loftbox;
    };

    publicUrl = mkOption {
      type = types.str;
      example = "https://loft.example.com";
    };
    workspaceUrl = mkOption {
      type = types.str;
      example = "https://ws.loft.example.com";
    };

    tls = {
      acme.email = mkOption {
        type = types.nullOr types.str;
        default = null;
      };
      certFile = mkOption {
        type = types.nullOr types.str;
        default = null;
      };
      keyFile = mkOption {
        type = types.nullOr types.str;
        default = null;
      };
    };

    oidc.providers = mkOption {
      type = types.attrsOf (types.submodule providerOptions);
      default = { };
    };

    hostMemMiB = mkOption {
      type = types.ints.positive;
      description = "Host RAM used to derive the default capacity.";
    };
    hostReserveMiB = mkOption {
      type = types.ints.unsigned;
      default = 8192;
    };
    hostServicesMiB = mkOption {
      type = types.ints.unsigned;
      default = 1024;
      description = "RAM the host's own services need, taken out of hostReserveMiB.";
    };
    capacity = mkOption {
      type = types.ints.between 1 slotLib.maxSlots;
      default = (cfg.hostMemMiB - cfg.hostReserveMiB) / cfg.guest.memMiB;
      defaultText = lib.literalExpression "(hostMemMiB - hostReserveMiB) / guest.memMiB";
    };
    idleTimeout = mkOption {
      type = types.str;
      default = "30m";
    };
    retentionDays = mkOption {
      type = types.ints.positive;
      default = 30;
    };

    guest = {
      memMiB = mkOption {
        type = types.ints.positive;
        default = 6144;
      };
      vcpu = mkOption {
        type = types.ints.positive;
        default = 2;
      };
      stateMiB = mkOption {
        type = types.ints.positive;
        default = 20480;
      };
      overheadMiB = mkOption {
        type = types.ints.unsigned;
        default = 256;
        description = "Host RAM one slot needs beside its guest RAM: QEMU, virtio-blk, 9p and two virtio-net devices.";
      };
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
      agents = mkOption {
        type = types.attrsOf agentType;
        default = { };
      };
    };

    gateway = {
      providers = mkOption {
        type = types.listOf types.str;
        default = [ ];
        description = "pi-ai provider names; each needs a provider-<name> secret.";
      };
      defaultModels = mkOption {
        type = types.listOf types.str;
        default = [ ];
      };
      defaultBudgetUsd = mkOption {
        type = types.numbers.nonnegative;
        default = 10;
      };
      budgetReset = mkOption {
        type = types.enum [
          "daily"
          "weekly"
          "monthly"
          "never"
        ];
        default = "monthly";
      };
      rpm = mkOption {
        type = types.ints.unsigned;
        default = 60;
      };
    };

    egress = {
      mode = mkOption {
        type = types.enum [
          "denylist"
          "allowlist"
        ];
        default = "denylist";
      };
      rules = mkOption {
        type = types.listOf (
          types.submodule {
            options = {
              host = mkOption { type = types.str; };
              action = mkOption {
                type = types.enum [
                  "allow"
                  "deny"
                ];
              };
              agent = mkOption {
                type = types.nullOr types.str;
                default = null;
              };
            };
          }
        );
        default = [ ];
      };
    };

    dev = {
      dex.enable = mkEnableOption "the built-in Dex IdP with demo users (dev only)";
      stubProvider.enable = mkEnableOption "the stub model upstream on 127.0.0.1:3010 (dev only)";
    };
  };

  config = mkIf cfg.enable {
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
        assertion = cfg.guest.memMiB != 2048;
        message = "services.loftbox.guest.memMiB must not be 2048: QEMU's microvm machine hangs (P9).";
      }
      {
        assertion = cfg.capacity * cfg.guest.overheadMiB + cfg.hostServicesMiB <= cfg.hostReserveMiB;
        message = "services.loftbox.hostReserveMiB (${toString cfg.hostReserveMiB}) cannot cover hostServicesMiB (${toString cfg.hostServicesMiB}) plus capacity (${toString cfg.capacity}) x guest.overheadMiB (${toString cfg.guest.overheadMiB}) = ${toString (cfg.capacity * cfg.guest.overheadMiB + cfg.hostServicesMiB)} MiB. Every slot costs host RAM outside its guest, and the unclaimed RAM on this host is hostMemMiB minus capacity x guest.memMiB; raise hostReserveMiB to at least that figure, or lower capacity.";
      }
      {
        assertion = cfg.capacity * cfg.guest.memMiB + cfg.hostReserveMiB <= cfg.hostMemMiB;
        message = "services.loftbox.capacity (${toString cfg.capacity}) x guest.memMiB (${toString cfg.guest.memMiB}) plus hostReserveMiB (${toString cfg.hostReserveMiB}) is ${toString (cfg.capacity * cfg.guest.memMiB + cfg.hostReserveMiB)} MiB, more than hostMemMiB (${toString cfg.hostMemMiB}); lower capacity or raise hostMemMiB.";
      }
      {
        assertion = lib.all (n: builtins.stringLength (slotLib.tap n) <= 15) slots;
        message = "TAP names are limited to 15 characters (P9).";
      }
      {
        assertion = publicHost != workspaceHost;
        message = "publicUrl and workspaceUrl must be different origins (P8).";
      }
      {
        assertion = providers != { };
        message = "services.loftbox needs at least one OIDC provider.";
      }
      {
        assertion = providerProblems == [ ];
        message = "services.loftbox.oidc.providers holds values the portal refuses at startup (internal/host/portal/config.go, ProviderConfig.validate): ${lib.concatStringsSep "; " providerProblems}. The unit would restart until systemd gives up, no origin would answer, and loftdev deploy would wait ten minutes and fail.";
      }
      {
        assertion = cfg.guest.stateMiB >= 1024;
        message = "services.loftbox.guest.stateMiB (${toString cfg.guest.stateMiB}) is below 1024 MiB, which the portal refuses at startup (internal/host/portal/config.go, Config.Validate).";
      }
      {
        assertion = (cfg.tls.certFile == null) == (cfg.tls.keyFile == null);
        message = "services.loftbox.tls.certFile and keyFile are set together.";
      }
      {
        assertion = lib.all (p: !(lib.hasPrefix "/nix/store" p.clientSecretFile)) (lib.attrValues cfg.oidc.providers);
        message = "OIDC client secrets must not be in the Nix store (P7).";
      }
      {
        assertion = lib.all (
          name:
          builtins.match "[a-z][a-z0-9-]{0,15}" name != null
          && name != "guest"
          && name != "terminal"
        ) (builtins.attrNames cfg.guest.agents);
        message = "Agent names must match [a-z][a-z0-9-]{0,15} and not be guest or terminal.";
      }
      {
        assertion = cfg.guest.agents != { } -> builtins.hasAttr cfg.guest.defaultAgent cfg.guest.agents;
        message = "services.loftbox.guest.defaultAgent must name one of services.loftbox.guest.agents.";
      }
      {
        assertion = lib.all (a: a.command != [ ]) (lib.attrValues cfg.guest.agents);
        message = "Every configured agent must have a non-empty command.";
      }
      {
        assertion = lib.all (
          r: r.agent == null || r.agent == "guest" || r.agent == "terminal" || builtins.hasAttr r.agent cfg.guest.agents
        ) cfg.egress.rules;
        message = "Egress rule agent filters must name guest, terminal, or a configured agent.";
      }
      {
        assertion = lib.all (
          name:
          let
            sc = config.systemd.services.${name}.serviceConfig;
          in
          sc.NoNewPrivileges == true && sc.ProtectSystem == "strict" && sc.ProtectHome == true && sc.PrivateTmp == true
        ) (lib.filter (name: builtins.match "loftbox-.*" name != null) (builtins.attrNames config.systemd.services));
        message = "Every loftbox-* host unit must keep the shared sandbox: NoNewPrivileges, ProtectSystem=strict, ProtectHome and PrivateTmp.";
      }
      {
        assertion = lib.all (
          n: lib.hasInfix "User=${slotName n}" config.systemd.units."microvm@slot-${toString n}.service".text
        ) slots;
        message = "Every slot's QEMU must run as that slot's own user: the rendered microvm@slot-<n> unit must set User=loftbox-slot-<n>.";
      }
      {
        assertion = lib.all (
          n:
          lib.any (
            r: builtins.match "d ${slotConfig n} 2770 loftbox-portal ${slotName n} -" r != null
          ) config.systemd.tmpfiles.rules
        ) slots;
        message = "Every slot's shared config directory must be created 2770 owned by loftbox-portal and that slot's group, so the portal writes files only that slot's QEMU can read.";
      }
    ];

    environment.systemPackages = [ cfg.package ];
    environment.etc = {
      "loftbox/portal.json".source = portalConfig;
      "loftbox/gateway.json".source = gatewayConfig;
      "loftbox/egress.json".source = egressConfig;
    };

    users.groups = {
      loftbox-vm = { };
      loftbox-portal = { };
      loftbox-gateway = { };
      loftbox-egress = { };
    } // forSlots (n: {
      name = slotName n;
      value = { };
    });
    users.users = {
      loftbox-portal = {
        isSystemUser = true;
        group = "loftbox-portal";
        extraGroups = [
          "loftbox-vm"
          "loftbox-egress"
        ];
      };
      loftbox-gateway = {
        isSystemUser = true;
        group = "loftbox-gateway";
      };
      loftbox-egress = {
        isSystemUser = true;
        group = "loftbox-egress";
        extraGroups = [ "loftbox-vm" ];
      };
    } // forSlots (n: {
      name = slotName n;
      value = {
        isSystemUser = true;
        group = slotName n;
        extraGroups = [
          "kvm"
          "loftbox-vm"
        ];
      };
    });

    systemd.tmpfiles.rules =
      [
        "d ${stateDir} 0755 loftbox-portal loftbox-vm -"
        "d ${stateDir}/tenants 2750 loftbox-portal loftbox-vm -"
        "d ${stateDir}/slots 2750 loftbox-portal loftbox-vm -"
        "d ${stateDir}/gateway 0700 loftbox-gateway loftbox-gateway -"
        "d ${stateDir}/egress 0750 loftbox-egress loftbox-egress -"
        "d /etc/loftbox 0755 root root -"
        "d ${secretsDir} 0700 root root -"
      ]
      ++ lib.concatMap (n: [
        "d ${stateDir}/slots/${toString n} 2750 loftbox-portal loftbox-vm -"
        "d ${slotConfig n} 2770 loftbox-portal ${slotName n} -"
      ]) slots;

    systemd.services = {
      loftbox-secrets = {
        description = "Generate missing Loftbox service tokens";
        wantedBy = [ "multi-user.target" ];
        serviceConfig = hardening // {
          Type = "oneshot";
          RemainAfterExit = true;
          ExecStart = "${lib.getExe cfg.package} secrets -dir ${secretsDir}";
          UMask = "0077";
          ReadWritePaths = [ secretsDir ];
        };
      };

      loftbox-gateway = hostService {
        description = "Loftbox model gateway";
        user = "loftbox-gateway";
        command = [
          (lib.getExe cfg.package)
          "gateway"
          "-config"
          "/etc/loftbox/gateway.json"
        ];
        credentials = [
          "gateway-admin.token"
          "egress-policy.token"
        ]
        ++ map (p: "provider-${p}") cfg.gateway.providers;
        extra.ReadWritePaths = [ "${stateDir}/gateway" ];
      };

      loftbox-egress = hostService {
        description = "Loftbox egress proxy";
        user = "loftbox-egress";
        command = [
          (lib.getExe cfg.package)
          "egress-proxy"
          "-config"
          "/etc/loftbox/egress.json"
        ];
        credentials = [
          "egress-policy.token"
          "egress-identity.key"
        ];
        extra = {
          SupplementaryGroups = [ "loftbox-vm" ];
          ReadWritePaths = [ "${stateDir}/egress" ];
          ReadOnlyPaths = [
            "${stateDir}/slots"
            "${stateDir}/tenants"
          ];
        };
      }
      // {
        after = [
          "network.target"
          "loftbox-secrets.service"
          "loftbox-gateway.service"
        ];
      };

      loftbox-portal = hostService {
        description = "Loftbox portal";
        user = "loftbox-portal";
        command = [
          (lib.getExe cfg.package)
          "portal"
          "-config"
          "/etc/loftbox/portal.json"
        ];
        credentials = [
          "gateway-admin.token"
          "egress-identity.key"
        ]
        ++ map (name: "oidc-${name}") (lib.attrNames credentialed);
        path = [
          config.systemd.package
          pkgs.e2fsprogs
        ];
        extra = {
          Group = "loftbox-vm";
          UMask = "0027";
          ReadWritePaths = [ stateDir ];
          ReadOnlyPaths = [ "${stateDir}/egress" ];
        };
      }
      // {
        after = [
          "network.target"
          "loftbox-secrets.service"
          "loftbox-gateway.service"
        ];
      };
    }
    // forSlots (n: {
      name = "microvm@slot-${toString n}";
      value.serviceConfig = {
        User = slotName n;
        Group = slotName n;
      };
    })
    // lib.optionalAttrs cfg.dev.stubProvider.enable {
      loftbox-stub-provider = hostService {
        description = "Loftbox stub model upstream (dev)";
        user = "loftbox-gateway";
        command = [
          (lib.getExe cfg.package)
          "stub-provider"
        ];
      };
    };

    security.polkit.enable = true;
    security.polkit.extraConfig = ''
      polkit.addRule(function (action, subject) {
        if (action.id !== "org.freedesktop.systemd1.manage-units" || subject.user !== "loftbox-portal") {
          return polkit.Result.NOT_HANDLED;
        }
        var unit = action.lookup("unit");
        var verb = action.lookup("verb");
        if (/^microvm@slot-[0-9]+\.service$/.test(unit) && (verb === "start" || verb === "stop")) {
          return polkit.Result.YES;
        }
        return polkit.Result.NOT_HANDLED;
      });
    '';

    microvm.host.startupTimeout = 180;
    microvm.autostart = [ ];
    microvm.vms = forSlots (n: {
      name = "slot-${toString n}";
      value = {
        evaluatedConfig = guestSystem;
        autostart = false;
        restartIfChanged = false;
      };
    });

    systemd.network.enable = true;
    networking.useNetworkd = lib.mkDefault true;
    systemd.network.netdevs = forSlots (n: {
      name = "40-${slotLib.tap n}";
      value = {
        netdevConfig = {
          Name = slotLib.tap n;
          Kind = "tap";
        };
        tapConfig = {
          User = slotName n;
          Group = "kvm";
          VNetHeader = true;
        };
      };
    });
    systemd.network.networks = forSlots (n: {
      name = "40-${slotLib.tap n}";
      value = {
        matchConfig.Name = slotLib.tap n;
        address = [ "${slotLib.hostIP n}/24" ];
        networkConfig = {
          ConfigureWithoutCarrier = true;
          LinkLocalAddressing = "no";
          IPv6AcceptRA = false;
        };
        linkConfig.RequiredForOnline = "no";
      };
    });

    networking.nftables.enable = true;
    networking.firewall = {
      enable = true;
      allowedTCPPorts = [
        80
        443
      ];
      interfaces = forSlots (n: {
        name = slotLib.tap n;
        value.allowedTCPPorts = [
          3001
          3128
        ];
      });
    };
    networking.nftables.tables.loftbox = {
      family = "inet";
      content = ''
        chain prerouting {
          type nat hook prerouting priority dstnat; policy accept;
          iifname "loft-s*" tcp dport 80 redirect to :3001
        }
        chain input {
          type filter hook input priority filter - 5; policy accept;
          iifname "loft-s*" jump tap_input
        }
        chain tap_input {
          ct state established,related accept
          ${lib.concatMapStrings (n: ''
            iifname "${slotLib.tap n}" ip daddr ${slotLib.hostIP n} tcp dport { 3001, 3128 } accept
          '') slots}
          drop
        }
        chain forward {
          type filter hook forward priority filter - 5; policy accept;
          iifname "loft-s*" drop
          oifname "loft-s*" drop
        }
      '';
    };

    services.caddy = {
      enable = true;
      email = cfg.tls.acme.email;
      virtualHosts =
        let
          tls = lib.optionalString (cfg.tls.certFile != null) "tls ${cfg.tls.certFile} ${cfg.tls.keyFile}";
        in
        {
          ${cfg.publicUrl}.extraConfig = ''
            ${tls}
            route {
              request_header -X-Loftbox-*
              ${lib.optionalString cfg.dev.dex.enable "reverse_proxy /dex/* 127.0.0.1:5556"}
              respond /metrics 404
              reverse_proxy 127.0.0.1:8090
            }
          '';
          ${cfg.workspaceUrl}.extraConfig = ''
            ${tls}
            route {
              request_header -X-Loftbox-*
              reverse_proxy /_loftbox/* 127.0.0.1:8090
              forward_auth 127.0.0.1:8090 {
                uri /auth
                header_up X-Loftbox-Auth-Request 1
                copy_headers X-Loftbox-Backend X-Loftbox-Tenant X-Loftbox-Key
              }
              reverse_proxy {http.request.header.X-Loftbox-Backend} {
                header_up -X-Loftbox-Backend
                flush_interval -1
              }
            }
          '';
        };
    };

    services.logrotate.settings.loftbox-egress = {
      files = "${stateDir}/egress/audit.jsonl";
      frequency = "daily";
      rotate = cfg.retentionDays;
      copytruncate = true;
      compress = true;
      missingok = true;
      su = "loftbox-egress loftbox-egress";
    };

    services.dex = mkIf cfg.dev.dex.enable {
      enable = true;
      settings = {
        issuer = dexIssuer;
        storage.type = "memory";
        web.http = "127.0.0.1:5556";
        enablePasswordDB = true;
        oauth2.skipApprovalScreen = true;
        staticClients = [
          {
            id = "loftbox";
            name = "Loftbox";
            secret = dexClientSecretValue;
            redirectURIs = [ "${cfg.publicUrl}/callback" ];
          }
        ];
        staticPasswords =
          (map (user: {
            email = "${user}@loftbox.test";
            hash = dexPasswordHash;
            username = user;
            userID = "dev-${user}";
          }) [
            "admin"
            "alice"
            "bob"
            "carol"
          ])
          ++ [
            {
              email = "outsider@outside.test";
              hash = dexPasswordHash;
              username = "outsider";
              userID = "dev-outsider";
            }
          ];
      };
    };
  };
}
