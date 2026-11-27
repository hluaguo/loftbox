{
  lib,
  stdenv,
  nodejs_24,
  pnpm_12,
  fetchPnpmDeps,
  pnpmConfigHook,
  makeWrapper,
  autoPatchelfHook,
}:

let
  root = ../../lint/oxlint;
in
stdenv.mkDerivation (finalAttrs: {
  pname = "loft-oxlint";
  version = "0.1.0";

  src = lib.fileset.toSource {
    inherit root;
    fileset = lib.fileset.unions [
      (root + "/package.json")
      (root + "/pnpm-lock.yaml")
      (root + "/pnpm-workspace.yaml")
      (root + "/oxlintrc.json")
      (root + "/loftbox-guard.mjs")
      (root + "/run.mjs")
      (root + "/test-rules.mjs")
    ];
  };

  pnpmDeps = fetchPnpmDeps {
    inherit (finalAttrs) pname version src;
    pnpm = pnpm_12;
    fetcherVersion = 5;
    hash = "sha256-NVs0d1XkzSVbDI5v6lIBSJG/dNpgg6RWDaSXrNfMkKY=";
  };

  nativeBuildInputs = [
    nodejs_24
    pnpm_12
    pnpmConfigHook
    makeWrapper
  ]
  ++ lib.optionals stdenv.hostPlatform.isLinux [ autoPatchelfHook ];
  buildInputs = lib.optionals stdenv.hostPlatform.isLinux [ stdenv.cc.cc.lib ];

  dontBuild = true;

  installPhase = ''
    runHook preInstall
    mkdir -p $out/lib/loft-oxlint
    cp -r package.json oxlintrc.json loftbox-guard.mjs run.mjs test-rules.mjs node_modules $out/lib/loft-oxlint/
    makeWrapper ${lib.getExe nodejs_24} $out/bin/loft-oxlint \
      --add-flags "$out/lib/loft-oxlint/run.mjs"
    runHook postInstall
  '';

  doInstallCheck = true;
  installCheckPhase = ''
    runHook preInstallCheck
    cd $out/lib/loft-oxlint
    node --test test-rules.mjs
    runHook postInstallCheck
  '';

  meta.mainProgram = "loft-oxlint";
})
