{
  cfg,
  pkgs,
  lib,
  loftPkgs,
  hostService,
}:
let
  dexIssuer = "${cfg.publicUrl}/dex";
  dexClientSecretValue = "loftbox-dev-only";
  dexClientSecret = pkgs.writeText "loftbox-dex-dev-client-secret" dexClientSecretValue;
  dexPasswordHash = "$2a$10$hYV6FDRZozAvO37AcM7c.eybm9uVbnhxddo16XwmlZBJX5WKv1m0O";

  stubModels =
    map
      (api: {
        id = "stub-${api}";
        provider = "stub";
        inherit api;
        baseUrl =
          if api == "anthropic-messages" then "http://127.0.0.1:3010" else "http://127.0.0.1:3010/v1";
        cost = {
          input = 1;
          output = 2;
          cacheRead = 0.1;
          cacheWrite = 1.25;
        };
        contextWindow = 128000;
        maxTokens = 8192;
      })
      [
        "openai-completions"
        "openai-responses"
        "anthropic-messages"
      ];

in
{
  oidc = {
    dex = {
      preset = "dex";
      tenantId = null;
      issuer = dexIssuer;
      clientId = "loftbox";
      clientSecretFile = toString dexClientSecret;
      denyEmails = [ ];
      allowEmails = [ ];
      allowDomains = [ "loftbox.test" ];
      allowGroups = [ ];
      groupsClaim = null;
      admins = [ "admin@loftbox.test" ];
      adminGroups = [ ];
      adminRole = null;
    };
  };
  providers = [
    {
      name = "stub";
      keyless = true;
      models = stubModels;
    }
  ];
  models = map (m: m.id) stubModels;
  portalRoute = "reverse_proxy /dex/* 127.0.0.1:5556";
  units = {
    loftbox-stub-provider = hostService {
      description = "Loftbox stub model upstream (dev)";
      user = "loftbox-gateway";
      command = [
        (lib.getExe loftPkgs.loftdev)
        "stub-provider"
      ];
    };
  };
  dex = {
    enable = true;
    settings = {
      issuer = dexIssuer;
      storage.type = "memory";
      web.http = "127.0.0.1:5556";
      enablePasswordDB = true;
      oauth2.skipApprovalScreen = true;
      staticClients = [
        {
          id = "loftbox";
          name = "Loftbox";
          secret = dexClientSecretValue;
          redirectURIs = [ "${cfg.publicUrl}/callback" ];
        }
      ];
      staticPasswords =
        (map
          (user: {
            email = "${user}@loftbox.test";
            hash = dexPasswordHash;
            username = user;
            userID = "dev-${user}";
          })
          [
            "admin"
            "alice"
            "bob"
            "carol"
          ]
        )
        ++ [
          {
            email = "outsider@outside.test";
            hash = dexPasswordHash;
            username = "outsider";
            userID = "dev-outsider";
          }
        ];
    };
  };
}
