{
  description = "Loftbox: multi-tenant AI agent workspaces on one KVM host";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/ac588ef1c914865dad517b337ea0eb9694a4021c";
    microvm.url = "github:microvm-nix/microvm.nix/194a254693f49af939a2b53d04982bd4b276fdb3";
    microvm.inputs.nixpkgs.follows = "nixpkgs";
    disko.url = "github:nix-community/disko/de5708739256238fb912c62f03988815db89ec9a";
    disko.inputs.nixpkgs.follows = "nixpkgs";
  };

  outputs =
    {
      self,
      nixpkgs,
      microvm,
      disko,
    }:
    let
      lib = nixpkgs.lib;
      systems = [
        "x86_64-linux"
        "aarch64-linux"
      ];
      forSystems = f: lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
      packagesFor =
        pkgs:
        let
          goPackage = args: pkgs.callPackage ./nix/packages/go.nix args;
          web-workspace = pkgs.callPackage ./nix/packages/web-workspace.nix { };
          web-portal = pkgs.callPackage ./nix/packages/web-portal.nix { };
          web-desktop = pkgs.callPackage ./nix/packages/web-desktop.nix { };
        in
        {
          inherit web-workspace web-portal web-desktop;
          loftbox = goPackage {
            pname = "loftbox";
            dirs = [
              "internal/host"
              "internal/shared"
              "gateway"
              "cmd/loftbox"
            ];
            vendorHash = "sha256-DFO+P0lpzleY5Q25oXTDGn8GebB8Ty5ytOZd8wHDGJU=";
            subPackages = [ "cmd/loftbox" ];
            testPackages = [ "./..." ];
            webDist = {
              "internal/host/portal/webdist/portal" = web-portal;
            };
          };
          loftdev = goPackage {
            pname = "loftdev";
            dirs = [
              "internal/host"
              "internal/shared"
              "gateway"
              "cmd/loftdev"
            ];
            vendorHash = "sha256-D98QANcsDqMjsEp+GeSee0VPBhDNb64BuL7ca/9q30g=";
            subPackages = [ "cmd/loftdev" ];
            testPackages = [ "./cmd/loftdev" ];
          };
          loftd = goPackage {
            pname = "loftd";
            dirs = [
              "internal/guest"
              "internal/shared"
              "cmd/loftd"
            ];
            vendorHash = "sha256-NjuHgp7v8UEPeb78CDbkXDakYUwEfqFa//EA9jTIBmE=";
            subPackages = [ "cmd/loftd" ];
            testPackages = [
              "./cmd/loftd"
              "./internal/guest/..."
              "./internal/shared/..."
            ];
            webDist = {
              "internal/guest/loftd/workspace" = web-workspace;
              "internal/guest/loftd/viewer" = web-desktop;
            };
          };
          cua-computer-server = pkgs.callPackage ./nix/packages/cua-computer-server.nix { };
          loft-agent = pkgs.callPackage ./nix/packages/loft-agent.nix { };
          loft-codex = pkgs.callPackage ./nix/packages/loft-codex.nix {
            codex-cli = pkgs.callPackage ./nix/packages/codex-cli.nix { };
          };
        };
    in
    {
      packages = forSystems (pkgs: packagesFor pkgs // { default = (packagesFor pkgs).loftbox; });

      devShells = forSystems (pkgs: {
        default = pkgs.mkShell {
          packages = [
            pkgs.go_1_27
            pkgs.nodejs_24
            pkgs.pnpm_12
            pkgs.chromium
          ];
          shellHook = ''
            rmdir "$NIX_BUILD_TOP" 2>/dev/null || true
            unset NIX_BUILD_TOP TMPDIR TMP TEMP TEMPDIR
          '';
        };
      });

      nixosModules = {
        host = import ./nix/modules/host { inherit self microvm; };
        guest = import ./nix/modules/guest { inherit self; };
        default = self.nixosModules.host;
        targets = {
          ssh = import ./nix/modules/targets/ssh.nix { inherit disko; };
        };
        agents = {
          claude = ./nix/modules/agents/claude.nix;
          codex = ./nix/modules/agents/codex.nix;
        };
      };

      nixosConfigurations =
        let
          host =
            modules:
            lib.nixosSystem {
              system = "x86_64-linux";
              modules = [ self.nixosModules.host ] ++ modules;
            };
          dev = lib.nixosSystem {
            system = "x86_64-linux";
            modules = [
              (import ./nix/modules/host {
                inherit self microvm;
                fixtures = import ./cmd/loftdev/fixtures.nix;
              })
              ./nix/modules/targets/dev-vm.nix
            ];
          };
        in
        {
          inherit dev;
          dev-deepseek = lib.nixosSystem {
            system = "x86_64-linux";
            modules = [
              (import ./nix/modules/host {
                inherit self microvm;
                fixtures = args: (import ./cmd/loftdev/fixtures.nix args) // {
                  providers = [ ];
                  models = [ ];
                  units = { };
                };
              })
              ./nix/modules/targets/dev-vm.nix
              ./nix/modules/targets/dev-deepseek.nix
            ];
          };
          example-google = host [
            self.nixosModules.targets.ssh
            self.nixosModules.agents.claude
            self.nixosModules.agents.codex
            ./examples/google.nix
          ];
          example-entra = host [
            self.nixosModules.targets.ssh
            ./examples/entra.nix
          ];
        };

      checks = forSystems (
        pkgs:
        let
          p = packagesFor pkgs;
        in
        {
          inherit (p)
            loftbox
            loftd
            loftdev
            web-workspace
            web-portal
            web-desktop
            loft-agent
            loft-codex
            ;
          host-source-boundary =
            assert lib.all (pkg: !(builtins.pathExists (pkg.src + "/internal/guest"))) [ p.loftbox p.loftdev ];
            pkgs.runCommand "host-source-boundary" { } "touch $out";
          prices = pkgs.runCommand "loftbox-prices-check" { nativeBuildInputs = [ p.loftdev ]; } ''
            loftdev gen prices -check \
              -from ${p.loft-agent}/lib/loft-agent/node_modules/@earendil-works/pi-ai \
              -out ${./gateway/prices.json}
            touch $out
          '';
        }
      );
    };
}
