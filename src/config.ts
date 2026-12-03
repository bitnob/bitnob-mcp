import type { BusinessCredentials } from "./auth.js";

// Settings come from environment variables (credentials) and command-line
// flags (what the server may do). Everything risky is off unless asked for.

export interface Config {
  business?: BusinessCredentials;
  enterpriseApiKey?: string;
  webhookSecret?: string;
  toolsets: string[] | "all";
  allowWrites: boolean;
  production: boolean;
  // With --production, the destructive tools that may load. The rest stay
  // locked.
  allowTools?: string[];
}

export const DEFAULT_TOOLSETS = ["balances", "exchange-rates", "transactions"];

const HELP = `Usage: bitnob-mcp [--toolsets a,b,c | --toolsets all] [--allow-writes] [--production [--allow-tools a,b]]

Environment:
  BITNOB_CLIENT_ID, BITNOB_CLIENT_SECRET   Business API credentials
  BITNOB_ENTERPRISE_API_KEY                Enterprise API key (optional)
  BITNOB_WEBHOOK_SECRET                    For verify_webhook_signature (optional)

Flags:
  --toolsets      Toolsets to load, comma-separated. Default: ${DEFAULT_TOOLSETS.join(",")}
  --allow-writes  Load tools that create or change things. Off by default.
  --production    Allow production credentials. Without it, the server only
                  makes changes when the credentials are sandbox credentials.
  --allow-tools   With --production: the tools that move money, cancel or
                  disable something, or rotate a secret that may load,
                  comma-separated. The rest stay locked. Each call to one of
                  them that could use real funds asks you to confirm first.
  --list-toolsets Print the toolsets and exit.`;

// Exits 2 on a toolset name that doesn't exist, so a typo doesn't silently
// load nothing.
export function checkToolsets(toolsets: Config["toolsets"], known: Iterable<string>) {
  if (toolsets === "all") return;
  const knownSet = new Set(known);
  const unknown = toolsets.filter((t) => !knownSet.has(t));
  if (unknown.length) {
    console.error(`Unknown toolset${unknown.length > 1 ? "s" : ""}: ${unknown.join(", ")}. Run bitnob-mcp --list-toolsets to see them.`);
    process.exit(2);
  }
}

// Exits 2 on an --allow-tools name that isn't a tool, so a typo doesn't
// leave a tool locked without saying so.
export function checkAllowTools(allowTools: string[] | undefined, known: Iterable<string>) {
  const knownSet = new Set(known);
  const unknown = (allowTools ?? []).filter((t) => !knownSet.has(t));
  if (unknown.length) {
    console.error(`--allow-tools: no tool named ${unknown.join(", ")}.`);
    process.exit(2);
  }
}

export function parseConfig(argv: string[], env: NodeJS.ProcessEnv): Config & { listToolsets: boolean } {
  const args = [...argv];
  let toolsets: string[] | "all" = DEFAULT_TOOLSETS;
  let allowWrites = false;
  let production = false;
  let listToolsets = false;
  let allowTools: string[] = [];
  // A boolean flag is on when given bare or as =true, and off as =false.
  // Anything else is an error, so a typo can never switch a gate on.
  const bool = (arg: string, inline: string | undefined): boolean => {
    if (inline === undefined || inline === "true") return true;
    if (inline === "false") return false;
    console.error(`${arg}: use true or false, or leave the value out.\n\n${HELP}`);
    process.exit(2);
  };
  while (args.length) {
    const arg = args.shift()!;
    const eq = arg.indexOf("=");
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    const inline = eq === -1 ? undefined : arg.slice(eq + 1);
    switch (flag) {
      case "--toolsets": {
        const value = inline ?? args.shift() ?? "";
        const names = value.split(",").map((s) => s.trim()).filter(Boolean);
        if (!names.length || value.startsWith("-")) {
          console.error(`--toolsets needs a comma-separated list of toolsets, or all.\n\n${HELP}`);
          process.exit(2);
        }
        if (names.includes("all") && names.length > 1) {
          console.error(`--toolsets all can't be combined with other toolsets.\n\n${HELP}`);
          process.exit(2);
        }
        toolsets = names[0] === "all" ? "all" : names;
        break;
      }
      case "--allow-tools": {
        const value = inline ?? args.shift() ?? "";
        const names = value.split(",").map((s) => s.trim()).filter(Boolean);
        if (!names.length || value.startsWith("-")) {
          console.error(`--allow-tools needs a comma-separated list of tool names.\n\n${HELP}`);
          process.exit(2);
        }
        allowTools = [...allowTools, ...names];
        break;
      }
      case "--allow-writes":
        allowWrites = bool(arg, inline);
        break;
      case "--production":
        production = bool(arg, inline);
        break;
      case "--list-toolsets":
        listToolsets = bool(arg, inline);
        break;
      case "--help":
      case "-h":
        console.error(HELP);
        process.exit(0);
      default:
        console.error(`Unknown option ${arg}\n\n${HELP}`);
        process.exit(2);
    }
  }
  const business = env.BITNOB_CLIENT_ID && env.BITNOB_CLIENT_SECRET
    ? { clientId: env.BITNOB_CLIENT_ID, clientSecret: env.BITNOB_CLIENT_SECRET }
    : undefined;
  return {
    business,
    enterpriseApiKey: env.BITNOB_ENTERPRISE_API_KEY || undefined,
    webhookSecret: env.BITNOB_WEBHOOK_SECRET || undefined,
    toolsets,
    allowWrites,
    production,
    allowTools,
    listToolsets,
  };
}
