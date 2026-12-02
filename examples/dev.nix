{
  services.loftbox = {
    enable = true;
    publicUrl = "http://portal.loftbox.localhost:8080";
    workspaceUrl = "http://ws.loftbox.localhost:8080";
    capacity = 2;
    guest = {
      memMiB = 3072;
      agents.byok = {
        label = "BYOK";
        command = [
          "loft-agent"
          "acp"
        ];
        signIn = "gateway";
        signInHosts = [ "api.openai.com" ];
      };
    };
  };
}
