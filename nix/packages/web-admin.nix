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
  pname = "web-admin";
  version = "0.1.0";

  src = lib.fileset.toSource {
    inherit root;
    fileset = lib.fileset.unions [
      (root + "/package.json")
      (root + "/pnpm-lock.yaml")
      (root + "/pnpm-workspace.yaml")
      (root + "/shared")
      (root + "/admin")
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
  env.LOFTBOX_TEST_PRICES_FILE = "${../../gateway/prices.json}";

  buildPhase = ''
    runHook preBuild
    pnpm --filter @loftbox/admin typecheck
    pnpm --filter @loftbox/admin build
    runHook postBuild
  '';

  doCheck = true;
  checkPhase = ''
    runHook preCheck
    pnpm --filter @loftbox/admin test
    runHook postCheck
  '';

  installPhase = ''
    runHook preInstall
    mkdir -p $out
    cp -r admin/dist/. $out/
    runHook postInstall
  '';
})
