{
  lib,
  stdenvNoCC,
  nodejs_24,
  pnpm_12,
  fetchPnpmDeps,
  pnpmConfigHook,
  makeWrapper,
  bash,
  workspaceUi ? null,
}:

let
  root = ../../agent;
in
stdenvNoCC.mkDerivation (finalAttrs: {
  pname = "loft-agent";
  version = "0.1.0";

  src = lib.fileset.toSource {
    inherit root;
    fileset = lib.fileset.unions [
      (root + "/package.json")
      (root + "/pnpm-lock.yaml")
      (root + "/pnpm-workspace.yaml")
      (root + "/tsconfig.json")
      (root + "/src")
      (root + "/test")
      (root + "/e2e")
    ];
  };

  pnpmDeps = fetchPnpmDeps {
    inherit (finalAttrs) pname version src;
    pnpm = pnpm_12;
    fetcherVersion = 5;
    hash = lib.fakeHash;
  };

  nativeBuildInputs = [
    nodejs_24
    pnpm_12
    pnpmConfigHook
    makeWrapper
  ];
  nativeCheckInputs = [ bash ];

  buildPhase = ''
    runHook preBuild
    pnpm typecheck
    runHook postBuild
  '';

  doCheck = true;
  checkPhase = ''
    runHook preCheck
    pnpm test
    runHook postCheck
  '';

  installPhase = ''
    runHook preInstall
    pnpm prune --prod --ignore-scripts
    mkdir -p $out/lib/loft-agent
    cp -r package.json src node_modules $out/lib/loft-agent/
    makeWrapper ${lib.getExe nodejs_24} $out/bin/loft-agent \
      --add-flags "--disable-warning=ExperimentalWarning $out/lib/loft-agent/src/main.ts" \
      --set NODE_ENV production ${lib.optionalString (workspaceUi != null) "--set LOFT_AGENT_UI ${workspaceUi}"}
    runHook postInstall
  '';

  meta.mainProgram = "loft-agent";
})
