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
  pname = "web-desktop";
  version = "0.1.0";

  src = lib.fileset.toSource {
    inherit root;
    fileset = lib.fileset.unions [
      (root + "/package.json")
      (root + "/pnpm-lock.yaml")
      (root + "/pnpm-workspace.yaml")
      (root + "/shared")
      (root + "/desktop")
    ];
  };

  pnpmDeps = fetchPnpmDeps {
    inherit (finalAttrs) pname version src;
    pnpm = pnpm_12;
    fetcherVersion = 5;
    hash = "sha256-tMogXTc7/KtXkqxM50E1N5W1q6+PdV+dIYR7pyRMR9c=";
  };

  nativeBuildInputs = [
    nodejs_24
    pnpm_12
    pnpmConfigHook
  ];
  nativeCheckInputs = [ bash ];

  buildPhase = ''
    runHook preBuild
    pnpm --filter @loftbox/desktop typecheck
    pnpm --filter @loftbox/desktop build
    runHook postBuild
  '';

  doCheck = true;
  checkPhase = ''
    runHook preCheck
    pnpm --filter @loftbox/desktop test
    runHook postCheck
  '';

  installPhase = ''
    runHook preInstall
    mkdir -p $out
    cp -r desktop/dist/. $out/
    runHook postInstall
  '';
})
