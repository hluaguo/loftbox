{
  lib,
  python313Packages,
  fetchPypi,
  xrandr,
  xset,
}:

let
  py = python313Packages;
  wheel =
    {
      pname,
      version,
      hash,
      dependencies,
      makeWrapperArgs ? [ ],
    }:
    py.buildPythonPackage {
      inherit
        pname
        version
        dependencies
        makeWrapperArgs
        ;
      format = "wheel";
      src = fetchPypi {
        pname = builtins.replaceStrings [ "-" ] [ "_" ] pname;
        inherit version hash;
        format = "wheel";
        dist = "py3";
        python = "py3";
      };
      pythonRelaxDeps = true;
      dontCheckRuntimeDeps = true;
    };

  cua-core = wheel {
    pname = "cua-core";
    version = "0.3.2";
    hash = "sha256-M0hus5b7N3kvXuKTb/qD3AgiDOS66+MhGrH1Ra42E+s=";
    dependencies = [ py.posthog ];
  };

  cua-auto = wheel {
    pname = "cua-auto";
    version = "0.1.2";
    hash = "sha256-1OS7nVEheRttr4V3ndIj8aypgBg23Vvy8yKgGYPFMow=";
    dependencies = with py; [
      pillow
      pynput
      pyperclip
      pywinctl
      mss
    ];
  };
in
py.toPythonApplication (wheel {
  pname = "cua-computer-server";
  version = "0.3.46";
  hash = "sha256-RfVR2ABU2PmTWQt0KOlOdBVQHbzNzaLKWtQUgwCIOz8=";
  makeWrapperArgs = [
    "--prefix"
    "PATH"
    ":"
    (lib.makeBinPath [
      xrandr
      xset
    ])
  ];
  dependencies =
    with py;
    [
      fastapi
      uvicorn
      pydantic
      pynput
      pillow
      aiohttp
      pyperclip
      websockets
      pywinctl
      playwright
      fastmcp
      xlib
      grpcio
      protobuf
      cua-core
      cua-auto
    ]
    ++ uvicorn.optional-dependencies.standard;
})
