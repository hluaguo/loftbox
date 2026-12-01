import { serve } from "./acp.ts";
import { loadConfig } from "./config.ts";

await serve(loadConfig(process.env));
