{
  lib,
  stdenvNoCC,
  nodejs_24,
  pnpm_12,
  fetchPnpmDeps,
  pnpmConfigHook,
  makeWrapper,
  codex-cli,
}:

let
  root = ../../codex;
in
stdenvNoCC.mkDerivation (finalAttrs: {
  pname = "loft-codex";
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
    ];
  };

  pnpmDeps = fetchPnpmDeps {
    inherit (finalAttrs) pname version src;
    pnpm = pnpm_12;
    fetcherVersion = 5;
    hash = "sha256-yrvR1OuOtOzljUf/3TTzLNAxXWId54J1hbMN0ef5q5w=";
  };

  nativeBuildInputs = [
    nodejs_24
    pnpm_12
    pnpmConfigHook
    makeWrapper
  ];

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
    pnpm install --prod --offline --ignore-scripts --frozen-lockfile
    mkdir -p $out/lib/loft-codex
    cp -r package.json src node_modules $out/lib/loft-codex/
    makeWrapper ${lib.getExe nodejs_24} $out/bin/loft-codex \
      --add-flags "--disable-warning=ExperimentalWarning $out/lib/loft-codex/src/main.ts" \
      --set-default LOFT_CODEX_EXECUTABLE ${lib.getExe codex-cli} \
      --set NODE_ENV production
    runHook postInstall
  '';

  meta.mainProgram = "loft-codex";
})
