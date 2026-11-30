{
  lib,
  stdenvNoCC,
  fetchurl,
  versionCheckHook,
}:

let
  version = "0.172.0";
  targets = {
    x86_64-linux = {
      npm = "x64";
      triple = "x86_64-unknown-linux-musl";
      hash = "sha512-YJq6Wz3PFXV5LZ0OQc3/o+gpM3pLmQ/8n8uM2zF/m0O/8zED+uSPT8Ln1KGRrqR8Q6eon9YdWlhueAunVTZ+eg==";
    };
    aarch64-linux = {
      npm = "arm64";
      triple = "aarch64-unknown-linux-musl";
      hash = "sha512-qLH5VdeTkPlknWgKkU11IlGMyyxKXp9vcj65libT3Zp4P3Kt7gEbK4YDXlDBqWtA09+fGnIUpWERs6BaNo86DA==";
    };
  };
  target = targets.${stdenvNoCC.hostPlatform.system};
in
stdenvNoCC.mkDerivation {
  pname = "codex-cli";
  inherit version;

  src = fetchurl {
    url = "https://registry.npmjs.org/@openai/codex/-/codex-${version}-linux-${target.npm}.tgz";
    inherit (target) hash;
  };

  sourceRoot = "package";
  dontStrip = true;
  dontPatchELF = true;
  installPhase = ''
    runHook preInstall
    mkdir -p "$out"
    cp -r vendor/${target.triple}/. "$out/"
    runHook postInstall
  '';

  doInstallCheck = true;
  nativeInstallCheckInputs = [ versionCheckHook ];

  meta = {
    mainProgram = "codex";
    platforms = [
      "x86_64-linux"
      "aarch64-linux"
    ];
    license = lib.licenses.asl20;
    homepage = "https://github.com/openai/codex";
  };
}
