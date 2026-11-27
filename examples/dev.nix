{
  services.loftbox = {
    enable = true;
    publicUrl = "http://portal.loftbox.localhost:8080";
    workspaceUrl = "http://ws.loftbox.localhost:8080";
    hostMemMiB = 12288;
    hostReserveMiB = 4096;
    guest.memMiB = 3072;
    dev.dex.enable = true;
    dev.stubProvider.enable = true;
  };
}
