{
  lib,
  stdenvNoCC,
  nodejs_24,
  pnpm_12,
  fetchPnpmDeps,
  pnpmConfigHook,
  bash,
}:

let
  root = ../../web;
in
stdenvNoCC.mkDerivation (finalAttrs: {
  pname = "web-workspace";
  version = "0.1.0";

  src = lib.fileset.toSource {
    inherit root;
    fileset = lib.fileset.unions [
      (root + "/package.json")
      (root + "/pnpm-lock.yaml")
      (root + "/pnpm-workspace.yaml")
      (root + "/shared")
      (root + "/workspace")
    ];
  };

  pnpmDeps = fetchPnpmDeps {
    inherit (finalAttrs) pname version src;
    pnpm = pnpm_12;
    fetcherVersion = 5;
    hash = "sha256-z2Rc6FnyQfdqrvzX2R3Fe+a+aWdavexxoMNK1dDhpE8=";
  };

  nativeBuildInputs = [
    nodejs_24
    pnpm_12
    pnpmConfigHook
  ];
  nativeCheckInputs = [ bash ];

  buildPhase = ''
    runHook preBuild
    pnpm --filter @loftbox/workspace typecheck
    pnpm --filter @loftbox/workspace build
    runHook postBuild
  '';

  doCheck = true;
  checkPhase = ''
    runHook preCheck
    pnpm --filter @loftbox/workspace test
    runHook postCheck
  '';

  installPhase = ''
    runHook preInstall
    mkdir -p $out
    cp -r workspace/dist/. $out/
    runHook postInstall
  '';
})
