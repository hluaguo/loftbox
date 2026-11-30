{
  lib,
  stdenvNoCC,
  nodejs_24,
  pnpm_12,
  fetchPnpmDeps,
  pnpmConfigHook,
  makeWrapper,
  jq,
  claude-code,
}:

let
  root = ../../claude;
in
stdenvNoCC.mkDerivation (finalAttrs: {
  pname = "loft-claude";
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
    hash = "sha256-LIyLOZjOgRuMmvKy6ux3K4ZVyzZO6Njt4/Uma++DuAY=";
  };

  nativeBuildInputs = [
    nodejs_24
    pnpm_12
    pnpmConfigHook
    makeWrapper
    jq
  ];

  buildPhase = ''
    runHook preBuild
    pnpm typecheck
    runHook postBuild
  '';

  doCheck = true;
  checkPhase = ''
    runHook preCheck
    sdk=$(jq -r .claudeCodeVersion node_modules/@anthropic-ai/claude-agent-sdk/package.json)
    if [ "$sdk" != "${claude-code.version}" ]; then
      echo "claude-agent-sdk in claude/package.json is built for Claude Code $sdk, but nixpkgs provides ${claude-code.version}; pin the matching SDK" >&2
      exit 1
    fi
    pnpm test
    runHook postCheck
  '';

  installPhase = ''
    runHook preInstall
    rm -rf node_modules
    pnpm install --prod --offline --ignore-scripts --frozen-lockfile
    mkdir -p $out/lib/loft-claude
    cp -r package.json src node_modules $out/lib/loft-claude/
    makeWrapper ${lib.getExe nodejs_24} $out/bin/loft-claude \
      --add-flags "--disable-warning=ExperimentalWarning $out/lib/loft-claude/src/main.ts" \
      --set-default LOFT_CLAUDE_EXECUTABLE ${lib.getExe claude-code} \
      --set NODE_ENV production
    runHook postInstall
  '';

  meta = {
    mainProgram = "loft-claude";
    license = lib.licenses.unfree;
  };
})
