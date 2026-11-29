{
  lib,
  buildGoModule,
  go_1_27,
  git,
  makeWrapper,
}:

let
  root = ../../lint;
in
(buildGoModule.override { go = go_1_27; }) {
  pname = "loftbox-vet";
  version = "0.1.0";

  src = lib.fileset.toSource {
    inherit root;
    fileset = lib.fileset.unions [
      (root + "/go.mod")
      (root + "/go.sum")
      (root + "/cmd")
      (root + "/vet")
      (root + "/exemptions")
      (root + "/repo")
    ];
  };

  vendorHash = "sha256-M2FNDnDsbuJiBMIGO3xKt3L1f+PKCeGJsZTHO//IaeE=";
  subPackages = [ "cmd/loftbox-vet" ];
  allowGoReference = true;

  env.CGO_ENABLED = 0;
  nativeBuildInputs = [ makeWrapper ];
  nativeCheckInputs = [ git ];

  checkPhase = ''
    runHook preCheck
    go test -p 1 ./...
    runHook postCheck
  '';

  postInstall = ''
    wrapProgram $out/bin/loftbox-vet --prefix PATH : ${lib.makeBinPath [ go_1_27 ]}
  '';

  meta.mainProgram = "loftbox-vet";
}
