{ lib }:

let
  hex2 = x: lib.fixedWidthString 2 "0" (lib.toLower (lib.toHexString x));
in
rec {
  maxSlots = 254;
  hostFwdBase = 13080;
  slirpMac = "02:00:00:00:00:01";

  tap = n: "loft-s${toString n}";
  hostIP = n: "10.77.${toString (n + 1)}.1";
  guestIP = n: "10.77.${toString (n + 1)}.2";
  hostFwd = n: hostFwdBase + n;
  unit = n: "microvm@slot-${toString n}";
  mac = n: "02:4c:46:00:${hex2 (n / 256)}:${hex2 (lib.mod n 256)}";

  describe = n: {
    slot = n;
    tap = tap n;
    hostIP = hostIP n;
    guestIP = guestIP n;
    hostFwd = hostFwd n;
    unit = unit n;
    mac = mac n;
  };

  hostOf =
    url:
    let
      m = builtins.match "[a-z]+://([^/]+)/?" url;
    in
    if m == null then throw "not an origin URL: ${url}" else builtins.head m;
}
