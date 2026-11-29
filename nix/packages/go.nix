{
  lib,
  buildGoModule,
  go_1_27,
  loftbox-vet,
  pname,
  subPackages,
  testPackages,
  dirs,
  vendorHash,
  webDist ? { },
}:

let
  root = ../..;
in
(buildGoModule.override { go = go_1_27; }) {
  inherit pname subPackages vendorHash;
  version = "0.1.0";

  src = lib.fileset.toSource {
    inherit root;
    fileset = lib.fileset.unions (
      [
        (root + "/go.mod")
        (root + "/go.sum")
        (root + "/lint/exemptions.json")
      ]
      ++ map (dir: root + "/${dir}") dirs
    );
  };


  env.CGO_ENABLED = 0;
  ldflags = [
    "-s"
    "-w"
  ];

  nativeCheckInputs = [ loftbox-vet ];

  preBuild = lib.concatStrings (
    lib.mapAttrsToList (dest: dist: ''
      rm -rf ${dest}
      cp -r ${dist} ${dest}
      chmod -R u+w ${dest}
    '') webDist
  );

  checkPhase = ''
    runHook preCheck
    loftbox-vet -sandbox -C .
    go test -p 1 ${lib.concatStringsSep " " testPackages}
    runHook postCheck
  '';

  meta.mainProgram = pname;
}
