import { Command } from "commander";
import mailBrand from "@domani/i18n/brand.json";

// Clack spinners add keypress listeners for Ctrl+C handling.
// Increase the limit to avoid false MaxListenersExceeded warnings during polling.
process.stdin.setMaxListeners(50);
import pc from "picocolors";
import { setApiUrlOverride, setAccountOverride, isValidAccountName, checkVersion, CLI_VERSION } from "./config.js";
import { ensureAuth } from "./auth.js";
import { fail } from "./ui.js";
import { APP_DOMAIN } from "./brand.js";
import { login } from "./commands/login.js";
import { logout } from "./commands/logout.js";
import { me } from "./commands/me.js";
import { accounts, use } from "./commands/accounts.js";
import { search } from "./commands/search.js";
import { buy } from "./commands/buy.js";
import { provision } from "./commands/provision.js";
import { list } from "./commands/list.js";
import { dns } from "./commands/dns.js";
import { tlds } from "./commands/tlds.js";
import { whois } from "./commands/whois.js";
import { suggest } from "./commands/suggest.js";
import { connect } from "./commands/connect.js";
import { status } from "./commands/status.js";
import { transfer } from "./commands/transfer.js";
import { adopt } from "./commands/adopt.js";
import { renew } from "./commands/renew.js";
import { importDomain } from "./commands/import.js";
import { email } from "./commands/email.js";
import { token } from "./commands/token.js";
import { tokens } from "./commands/tokens.js";
import { settings } from "./commands/settings.js";
import { authCode } from "./commands/auth-code.js";
import { transferAway } from "./commands/transfer-away.js";
import { contact } from "./commands/contact.js";
import { parking } from "./commands/parking.js";
import { analytics } from "./commands/analytics.js";
import { webhooks } from "./commands/webhooks.js";
import { sell } from "./commands/sell.js";
import { deals } from "./commands/deals.js";
import { broker } from "./commands/broker.js";
import { follow, unfollow, watchlist } from "./commands/watchlist.js";
import { notifications } from "./commands/notifications.js";
import { invoices } from "./commands/invoices.js";
import { billing } from "./commands/billing.js";
import { upgrade } from "./commands/upgrade.js";
import { cancel } from "./commands/cancel.js";
import { nameservers } from "./commands/nameservers.js";
import { update } from "./commands/update.js";
import { uninstall } from "./commands/uninstall.js";
import { schema } from "./commands/schema.js";
import { cardList, cardAdd, cardRemove } from "./commands/card.js";
import { workspace } from "./commands/workspace.js";
import { httpRoute } from "./commands/http-route.js";
import { assistant } from "./commands/assistant.js";
import { agents } from "./commands/agents.js";
import { mailbox } from "./commands/mailbox.js";
import { hostnameBinding } from "./commands/hostname-binding.js";
import { serveMcpBridge } from "./mcp-bridge.js";
const program = new Command();

program
  .name("domani")
  .description(`Domain names for developers and AI agents - ${APP_DOMAIN}`)
  .version(CLI_VERSION)
  .option("--api-url <url>", "Override API base URL")
  .option("--account <name>", "Act as this saved CLI account (overrides DOMANI_ACCOUNT and 'domani use')")
  .configureOutput({
    outputError: (str, write) => {
      // Strip Commander's "error: " prefix, we'll reformat it
      const msg = str.replace(/^error:\s*/i, "").trimEnd();
      const sub = process.argv.slice(2).find((a) => !a.startsWith("-"));
      const helpCmd = sub ? `domani ${sub} --help` : "domani --help";
      const wantJson = process.argv.includes("--json") || !process.stdout.isTTY;
      if (wantJson) {
        const payload = {
          error: msg,
          code: "cli_usage_error",
          hint: `Run '${helpCmd}' to see available options.`,
        };
        process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
        return;
      }
      write(`${pc.red("✗")} ${msg}\n`);
      // Suggest help for unknown option / missing argument errors
      if (/unknown option|missing required|expected argument|unknown command/i.test(msg)) {
        write(`${pc.dim(`  Run \`${helpCmd}\` to see available options.`)}\n`);
      }
    },
  })
  .hook("preAction", async (thisCommand, actionCommand) => {
    const opts = thisCommand.opts();
    const jsonMode = !!(process.argv.includes("--json") || !process.stdout.isTTY);
    if (opts.apiUrl) {
      try {
        setApiUrlOverride(opts.apiUrl);
      } catch (err) {
        fail(err instanceof Error ? err.message : String(err), {
          code: "validation_error",
          hint: "Pass an https:// API URL (or http://localhost:<port> for local development).",
          json: jsonMode,
        });
      }
    }
    for (const [label, name] of [["--account", opts.account], ["DOMANI_ACCOUNT", process.env.DOMANI_ACCOUNT]]) {
      if (name && !isValidAccountName(name)) {
        fail(`Invalid ${label} name: ${name}`, { code: "validation_error", hint: "Use letters, digits, dot, dash or underscore (up to 63 characters)" });
      }
    }
    if (opts.account) setAccountOverride(opts.account);

    // TTY auto-detect: when stdout is piped (not a terminal),
    // auto-enable JSON output for commands that support it.
    // This lets agents run `domani list | jq` without --json.
    if (!process.stdout.isTTY) {
      const hasJsonOpt = actionCommand.options.some(
        (o: { long?: string }) => o.long === "--json"
      );
      if (hasJsonOpt) {
        actionCommand.setOptionValue("json", true);
      }
    }

    // Ensure auth before any authenticated command runs.
    // before any command spinner starts, so clack doesn't conflict.
    const publicCommands = ["login", "logout", "accounts", "use", "search", "suggest", "tlds", "whois", "schema", "update", "uninstall", "mcp"];
    if (!publicCommands.includes(actionCommand.name())) {
      await ensureAuth();
    }
  });

// ── Auth ──────────────────────────────────────────────

program
  .command("login")
  .description(`Log in to ${APP_DOMAIN} (opens browser)`)
  .option("--json", "Output as JSON (returns auth_url for non-interactive approval)")
  .option("--no-open", "Don't open browser (print URL instead)")
  .option("--scopes <scopes>", "Request a comma-separated, least-privilege scope set")
  .option("--mailboxes <addresses>", "Confine the credential to these comma-separated mailbox addresses")
  .option("--label <label>", "Human-readable label shown on the approval screen")
  .option("--expires-in <seconds>", "Delegated credential lifetime in seconds (3600-31536000)")
  .option("--surface <surface>", "Attribute onboarding: cli, mcp, plugin, skill, or api", "cli")
  .addHelpText("after", `
Examples:
  domani login                          # interactive login (opens browser)
  domani login --scopes domains:read,search --label "Project agent" --expires-in 86400
  domani login --scopes email:read,email:write --mailboxes support@acme.com --label "Support agent"
  domani login --surface mcp            # authenticate an MCP integration
  domani login --surface plugin         # authenticate the Domani agent plugin
  domani login --json                   # non-interactive (returns auth_url)
  domani login --no-open                # print login URL without opening browser
  domani login --account work           # save a second Domani account as "work"
  DOMANI_API_KEY=domani_sk_xxx domani list  # skip login, use env var`)
  .action(login);

program
  .command("logout")
  .description("Forget the saved login of the current account (or --account <name>)")
  .option("--yes", "Skip confirmation")
  .option("--json", "Output as JSON")
  .action(logout);

program
  .command("accounts")
  .description("List the Domani accounts saved in this CLI and the one in use")
  .option("--json", "Output as JSON")
  .addHelpText("after", `
Examples:
  domani accounts                       # list saved accounts, * marks the one in use
  domani login --account work           # add another account
  domani use work                       # make it the default for every command
  domani --account work list            # use it for one command
  DOMANI_ACCOUNT=work domani mcp serve  # pin an agent's MCP bridge to it

Precedence: DOMANI_API_KEY, then --account, then DOMANI_ACCOUNT, then 'domani use'.`)
  .action(accounts);

program
  .command("use <name>")
  .description("Switch the active account (see: domani accounts)")
  .option("--json", "Output as JSON")
  .action(use);

program
  .command("me")
  .description("Show account info")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .addHelpText("after", `
Examples:
  domani me                             # show account overview
  domani me --json                      # machine-readable account info
  domani me --json --fields email,plan  # just email and plan`)
  .action(me);

program
  .command("invoices")
  .description("List payment invoices")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .option("--limit <n>", "Max invoices to show (default 20)")
  .action(invoices);

program
  .command("card [action]")
  .description("Manage payment methods (list, add, remove)")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .option("--yes", "Skip confirmation prompt (for remove)")
  .action(async (action, options) => {
    if (!action || action === "list") return cardList(options);
    if (action === "add") return cardAdd(options);
    if (action === "remove") return cardRemove(options);
    fail(`Unknown action: ${action}`, { hint: "Use: domani card list, domani card add, or domani card remove" });
  });

program
  .command("upgrade")
  .description("Upgrade to Agent ($19/month)")
  .option("--json", "Output as JSON (returns checkout URL)")
  .action(upgrade);

program
  .command("cancel")
  .description("Cancel your paid subscription (access continues until end of billing period)")
  .option("--yes", "Confirm cancellation (required in non-interactive / --json mode)")
  .option("--json", "Output as JSON")
  .action(cancel);

// Hidden alias for backwards compatibility
program
  .command("billing", { hidden: true })
  .option("--json", "Output as JSON (returns checkout URL)")
  .action(billing);

program
  .command("token")
  .description("Print your API key (masked by default; pass --reveal for the full key)")
  .option("--json", "Output as JSON")
  .option("--reveal", "Print the full unmasked key")
  .action(token);

program
  .command("mcp [action]")
  .description("Run the secure local MCP bridge (stdio)")
  .option("--verbose", "Write bridge lifecycle messages to stderr")
  .addHelpText("after", `
Examples:
  domani login                          # authenticate once in your browser
  domani mcp serve                      # stdio bridge for agent plugins
  domani --account work mcp serve       # pin the bridge to one saved account
  DOMANI_ACCOUNT=work domani mcp serve  # same, from the plugin's environment

The bridge reads the API token from the OS keychain. It never prints the token
or places it in an MCP/plugin configuration file.`)
  .action(async (action, options) => {
    if (action && action !== "serve") {
      fail(`Unknown action: ${action}`, { hint: "Use: domani mcp serve" });
      return;
    }
    await serveMcpBridge({ verbose: options.verbose });
  });

program
  .command("tokens [action]")
  .description("Manage API tokens (list/create/revoke)")
  .option("--name <name>", "Token name (for create)")
  .option("--scopes <scopes>", "Comma-separated permission scopes (for create)")
  .option("--expires-in <seconds>", "Token lifetime in seconds (for create, min 3600)")
  .option("--agent-identity <id>", "Bind this token to an owned agent identity")
  .option("--token-id <id>", "Token ID (for revoke)")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .addHelpText("after", `
Examples:
  domani tokens list                                    # list all tokens
  domani tokens create --name "CI" --scopes "domains:read,search"
  domani tokens create --name "Support agent" --agent-identity agent_abc123
  domani tokens revoke --token-id tok_abc123`)
  .action(tokens);

// ── Discovery ─────────────────────────────────────────

program
  .command("search [domain] [tlds...]")
  .description("Check availability - domani search myapp .io .fm .xyz")
  .option("--tlds <tlds>", "Comma-separated TLDs (e.g. com,io,dev)")
  .option("--max-price <price>", "Maximum price filter")
  .option("--all", "Show taken domains too")
  .option("--expand", "Check 30+ TLDs including creative/exotic extensions")
  .option("--sort <sort>", "dropping (taken names about to become free first) or newest (latest registrations first), with why")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .addHelpText("after", `
Examples:
  domani search myapp                   # check popular TLDs
  domani search myapp --sort dropping   # taken names about to become free, with when
  domani search myapp .io .fm .xyz      # specific TLDs
  domani search myapp --expand          # check 30+ TLDs
  domani search myapp --max-price 20    # only affordable options
  domani search myapp --json            # machine-readable output`)
  .action(search);

program
  .command("tlds")
  .description("List the TLDs Domani sells, with pricing")
  .option("--kind <kinds>", "Kinds to show, comma-separated: tld, second_level, alt_root (default: tld,second_level; alt_root does not resolve in public DNS)")
  .option("--max-price <price>", "Maximum registration price")
  .option("--min-price <price>", "Minimum registration price")
  .option("--sort <field>", "Sort by: price, tld, renewal (default: tld)")
  .option("--search <term>", "Filter TLDs by name")
  .option("--limit <n>", "Limit results")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .action(tlds);

program
  .command("whois <domain>")
  .description("WHOIS/RDAP lookup for any domain")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .action(whois);

program
  .command("suggest [prompt]")
  .description("AI-powered domain name suggestions")
  .option("--count <n>", "Number of suggestions (1-20, default 10)")
  .option("--tlds <tlds>", "Preferred TLDs, comma-separated (e.g. com,dev,ai)")
  .option("--style <style>", "Name style: single, creative, short, brandable, keyword")
  .option("--lang <lang>", "Language inspiration: japanese, spanish, french, italian, latin, nordic, arabic, sanskrit")
  .option("--timeout <seconds>", "Request timeout in seconds (default: 60)")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .addHelpText("after", `
Examples:
  domani suggest "cat sitting marketplace"
  domani suggest "AI code editor" --style creative --tlds ai,dev
  domani suggest "meditation app" --lang japanese --count 5`)
  .action(suggest);

// ── Registration ──────────────────────────────────────

program
  .command("buy [domains...]")
  .description("Purchase one or more domains")
  .option("--years <n>", "Registration years, 1-10 (default: each TLD's minimum, 1 for most, 2 for .ai)")
  .option("--max-price <usd>", "Ceiling for the total charge of the term (default: the total shown)")
  .option("--yes", "Skip confirmation prompt")
  .option("--dry-run", "Show what would happen without executing")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .addHelpText("after", `
Examples:
  domani buy myapp.dev                          # buy one domain
  domani buy myapp.dev myapp.com myapp.ai       # buy multiple
  domani buy myapp.ai --dry-run --years 3       # preview a 3-year term (.ai: 2 years at least)
  domani buy myapp.dev --yes                    # skip confirmation
  domani buy myapp.dev --yes --max-price 15     # never pay more than $15
  domani buy myapp.dev --json                   # machine-readable output`)
  .action(buy);

program
  .command("provision <domain>")
  .description("Give an agent a full identity: domain + mailbox + webhook in one call")
  .option("--slug <slug>", "Mailbox local part (e.g. 'hi' for hi@domain). Default 'hi'")
  .option("--name <name>", "Display name for outbound email")
  .option("--webhook <url>", "HTTPS URL to receive inbound email + domain events")
  .option("--authorization-env <name>", "Read the webhook Authorization value from this environment variable")
  .option("--api-key-env <name>", "Read the webhook X-API-Key value from this environment variable")
  .option("--years <n>", "Registration years (1-10, default 1)")
  .option("--max-price <usd>", "Ceiling for the domain charge (default: the listed price)")
  .option("--payment-method <method>", "card, usdc, or balance")
  .option("--yes", "Confirm purchase (required in non-interactive / --json mode)")
  .option("--dry-run", "Show what would happen without executing")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .addHelpText("after", `
Examples:
  domani provision myagent.run                                 # domain + hi@ mailbox
  domani provision myagent.run --slug hey --name "My Agent"    # custom mailbox
  DOMANI_SENDER_AUTH="Bearer secret" domani provision myagent.run --webhook https://me.dev/inbox --authorization-env DOMANI_SENDER_AUTH
  domani provision myagent.run --dry-run                       # preview`)
  .action(provision);

program
  .command("adopt <domain>")
  .description("Inspect an existing domain and plan the safest connection or transfer")
  .option("--json", "Output the complete machine-readable plan as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .addHelpText("after", `
Examples:
  domani adopt myapp.com
  domani adopt myapp.com --json`)
  .action(adopt);

program
  .command("transfer <domain>")
  .description("Transfer a domain from another registrar")
  .option("--auth-code <code>", "EPP/auth code from current registrar (prefer --auth-code-env to avoid ps/history exposure)")
  .option("--auth-code-env <name>", "Read the EPP/auth code from this environment variable")
  .option("--max-price <usd>", "Ceiling for the transfer charge in USD")
  .option("--yes", "Skip confirmation prompt (required in non-interactive / --json mode)")
  .option("--watch", "If not eligible: poll until the lock lifts and continue, or register a server watch (email + webhook) for a dated wait")
  .option("--dry-run", "Show what would happen without executing")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .addHelpText("after", `
Examples:
  domani transfer myapp.com --auth-code ABC123XYZ
  domani transfer myapp.com --auth-code ABC123XYZ --dry-run
  domani transfer myapp.com --auth-code ABC123XYZ --yes
  domani transfer myapp.com --watch --auth-code ABC123XYZ --yes   # park it: waits for the unlock, then completes`)
  .action(transfer);

program
  .command("renew [domain]")
  .description("Renew a domain")
  .option("--years <n>", "Number of years (1-10, default: 1)")
  .option("--max-price <usd>", "Ceiling for the renewal charge (default: the price shown)")
  .option("--yes", "Skip confirmation prompt")
  .option("--dry-run", "Show what would happen without executing")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .addHelpText("after", `
Examples:
  domani renew myapp.dev                        # renew one year at the price shown
  domani renew myapp.dev --years 3 --dry-run    # preview the total without renewing
  domani renew myapp.dev --yes --max-price 40   # never pay more than $40`)
  .action(renew);

program
  .command("import <domain>")
  .description("Import a domain you own at another registrar")
  .option("--verify", "Verify DNS ownership and complete import")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .addHelpText("after", `
Examples:
  domani import myapp.com               # start import (shows TXT record to add)
  domani import myapp.com --verify      # verify TXT record and complete import`)
  .action(importDomain);

program
  .command("sell <domain>")
  .description("List a domain for sale (verify ownership via TXT record)")
  .option("--price <amount>", "Sale price in USD")
  .option("--verify", "Verify DNS ownership and activate listing")
  .option("--transfer-code <code>", "Submit transfer/auth code for an active deal")
  .option("--cancel", "Remove domain from sale")
  .option("--status", "Check listing status")
  .option("--description <text>", "Listing description")
  .option("--yes", "Skip confirmation")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .addHelpText("after", `
Examples:
  domani sell myapp.dev --price 5000                    # list for $5,000
  domani sell myapp.dev --price 5000 --description "Great brand name"
  domani sell external.com --price 2000                 # external domain (needs TXT verify)
  domani sell external.com --verify                     # verify TXT record
  domani sell myapp.dev --status                        # check listing status
  domani sell myapp.dev --cancel                        # remove from sale
  domani sell myapp.dev --transfer-code ABC123          # provide EPP code for a deal`)
  .action(sell);

// ── Management ────────────────────────────────────────

program
  .command("route [action] [id]")
  .description("Manage short-lived HTTP routes")
  .option("--hostname <hostname>", "Public hostname; omitted only when token policy can auto-assign")
  .option("--upstream <url>", "HTTP or HTTPS upstream origin")
  .option("--domain <domain>", "Filter routes by owned domain")
  .option("--status <status>", "Filter: active, expired, deleted, suspended, all")
  .option("--limit <n>", "Routes per page for list (default 50, max 100)")
  .option("--cursor <cursor>", "Page cursor from the previous list (printed as More: --cursor ...)")
  .option("--expires-in <seconds>", "Lease duration in seconds (60-86400)")
  .option("--host-header <mode>", "Host header mode: public or upstream")
  .option("--upstream-verification <mode>", "Verification mode: none or signed_headers")
  .option("--upstream-authorization-env <name>", "Read a write-only upstream Authorization value from this environment variable")
  .option("--upstream-api-key-env <name>", "Read a write-only upstream X-Api-Key value from this environment variable")
  .option("--clear-upstream-headers", "Clear stored write-only upstream authentication headers")
  .option("--idempotency-key <key>", "Stable retry key; generated and persisted by default")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .addHelpText("after", `
Examples:
  domani route create --hostname preview.example.com --upstream http://bore.pub:45255
  domani route list --domain example.com --status active
  domani route list --cursor <next_cursor>         # next page
  domani route refresh route_123 --expires-in 3600
  domani route rotate-verification route_123
  domani route rotate-headers route_123 --upstream-authorization-env SPRITES_AUTH
  domani route delete route_123`)
  .action(httpRoute);

program
  .command("assistant [action] [id]")
  .description(`${mailBrand.mailProductName} assistant: Today decisions, settings, consent, history import, activity (private preview)`)
  .option("--enable", "Show Today decisions and prepare drafts on demand (for set)")
  .option("--disable", "Stop surfacing decisions; shadow analysis may continue (for set)")
  .option("--shadow", "Analyze mail without surfacing decisions (for set)")
  .option("--no-shadow", "Stop shadow analysis (for set)")
  .option("--pause", "Pause every kind of processing (for set)")
  .option("--resume", "Resume processing (for set)")
  .option("--mailboxes <ids>", "Comma-separated owned mailbox IDs to process (for set, preview)")
  .option("--none", "Disable every mailbox; cancels a running import (for set)")
  .option("--days <n>", "History window in days (for set, preview; default 30)")
  .option("--attachment-vision <mode>", "on or off: let the model read images in attachments (for set)")
  .option("--consent", "Record explicit AI consent (required for preview)")
  .option("--option <id>", "Decision option to choose (for choose)")
  .option("--decision <id>", "Decision ID (for choose)")
  .option("--decision-version <n>", "Decision version (for choose)")
  .option("--item-version <n>", "Work item version fence (for choose, instruct, snooze, ignore, take-over, correct)")
  .option("--scope <scope>", "With ignore: also mute the sender, sender_domain or situation (default item)")
  .option("--text <text>", "Instruction or corrected value (for instruct, correct)")
  .option("--until <iso>", "Snooze until this ISO 8601 date-time (for snooze)")
  .option("--field <name>", "Analysis field to correct (for correct)")
  .option("--limit <n>", "Number of activity entries (for activity)")
  .option("--out <file>", "Write the export to a file instead of stdout (for export)")
  .option("--correspondent <email>", "The person you are about to answer (for brief)")
  .option("--mailbox <address>", "Restrict the correspondent brief to one mailbox (for brief)")
  .option("--category <kind>", "Only one kind of matter: invoice, meeting_request, newsletter... (for today)")
  .option("--tag <name>", "Only the matters carrying this tag (for today)")
  .option("--add <tags>", "Tags to put on the matter, comma separated (for tag)")
  .option("--remove <tags>", "Tags to take off the matter, comma separated (for tag)")
  .option("--yes", "Confirm deletion of derived data (for delete)")
  .option("--plan <id>", "Action plan to approve or reject (for approve, reject)")
  .option("--ttl <seconds>", "How long to hold the task lease, 30 to 3600 (for lease)")
  .option("--effects <json>", "JSON array of effects to ask for (for effects)")
  .option("--question <text>", "The question for the owner (for escalate)")
  .option("--options <json>", "JSON array of { key, label, outcome } the owner may pick (for escalate)")
  .option("--outcome <outcome>", "done, blocked or handed_back (for report)")
  .option("--summary <text>", "What was done and how it ended (for report)")
  .option("--claims <json>", "JSON array of { kind, ref } reconciled with the receipts (for report)")
  .option("--evidence <refs>", "Comma-separated evidence refs (for escalate, report)")
  .option("--idempotency-key <key>", "Stable retry key; generated and persisted by default")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .addHelpText("after", `
Actions:
  today                      Now, Needs you, Waiting, Upcoming, Handled (--category keeps one kind, --tag one tag)
  settings                   Opt-in state, consent, and mailbox scope
  set                        Change settings (--enable, --shadow, --pause, --mailboxes, --none, --days)
  preview                    Record consent and start a background history import
  backfill | retry           Follow the import or requeue its terminal failures
  item <id>                  One work item with its Decision and options
  choose | instruct | snooze | ignore | take-over | correct <id>
                             Record your decision on a work item (fenced by --item-version)
  approve | reject <id>      Answer a waiting action plan (--plan, fenced by --item-version)
  tag <id>                   Put tags on a matter or take them off (--add, --remove; a tag confirmed once is applied on its own next time)
  brief <id>                 The situation brief of a work item (or --correspondent for a person)
  facts | sender <id>        What was established, or who is behind the matter (organisation, people, history)
  task <id>                  The task envelope an assignee works from: brief, facts, delegation, plans, lease
  lease | release <id>       Hold the task while working it, or give it back
  effects <id>               Ask for effects on a task (--effects JSON); the level and the grants decide
  escalate <id>              Stop and ask the owner (--question, --options, --evidence)
  report <id>                Report done, blocked or handed back (--outcome, --summary, --claims)
  plan <id>                  Exact preview of a prepared reply
  activity                   Content-free interaction and receipt log
  rules                      The standing delegations (match, assignee, level, grants)
  approvals                  The plans waiting for you and the questions your agents asked
  suggestions                The rules the assistant proposes from what recurred
  metrics                    The seven numbers per account and per rule (--days)
  export | delete            Export or delete derived assistant data (source mail is never touched)

Examples:
  domani assistant settings
  domani assistant preview --mailboxes mbx_123,mbx_456 --consent
  domani assistant backfill
  domani assistant today
  domani assistant item wi_789
  domani assistant choose wi_789 --item-version 3 --decision dec_1 --decision-version 1 --option opt_send
  domani assistant snooze wi_789 --item-version 3 --until 2026-09-03T09:00:00Z
  domani assistant tag wi_789 --item-version 3 --add lumenworks
  domani assistant today --tag lumenworks
  domani assistant task wi_789
  domani assistant effects wi_789 --effects '[{"kind":"label","mailbox_id":"mbx_123","add":["finance"]}]'
  domani assistant escalate wi_789 --question "Pay the invoice now or on the due date?" --evidence message:msg_1
  domani assistant report wi_789 --outcome done --summary "Filed and labelled" --claims '[{"kind":"label","ref":"plan:pl_1"}]'
  domani assistant plan plan_42
  domani assistant set --none
  domani assistant delete --yes

This command never sends mail. Choosing an option prepares an exact draft; review it
with "assistant plan" and send it through the normal reply endpoint
(POST /api/emails/{address}/messages/{id}/reply with assistant_plan_id) or from the app.
Tokens need the assistant:read scope for reads and assistant:write for changes.`)
  .action(assistant);

program
  .command("binding [action] <domain> [id]")
  .description("Manage HTTP edge hostname bindings and certificates")
  .option("--hostname <hostname>", "Exact hostname, wildcard, or apex")
  .option("--browser-mode <mode>", "stateless, dedicated_site, or trusted_same_site")
  .option("--expected-zone-version <version>", "Zone version returned by binding plan")
  .option("--acknowledgements <values>", "Comma-separated acknowledgement identifiers")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .addHelpText("after", `
Examples:
  domani binding list example.com
  domani binding plan example.com --hostname '*.example.com' --browser-mode stateless
  domani binding create example.com --hostname '*.example.com' --expected-zone-version <version>
  domani binding verify example.com binding_123`)
  .action((action, domain, id, options) => hostnameBinding(domain, action, id, options));

program
  .command("list")
  .alias("domains")
  .description("List your domains")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .addHelpText("after", `
Examples:
  domani list                           # list all domains
  domani domains                        # alias for list
  domani list --json --fields domain,expires_at`)
  .action(list);

program
  .command("status [domain]")
  .description("Check domain health (DNS, SSL, email, expiry)")
  .option("--timeout <seconds>", "Request timeout in seconds (default: 30)")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .action(status);

program
  .command("connect [domain] [target]")
  .description("Connect domain to a hosting/email provider")
  .option("--provider <name>", "Provider name (e.g. vercel, google-workspace)")
  .option("--method <name>", "Connection method (e.g. cname-only)")
  .option("--list", "List available providers")
  .option("--dry-run", "Show what would happen without executing")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .addHelpText("after", `
Examples:
  domani connect --list                                 # list providers
  domani connect myapp.dev vercel                       # connect to Vercel
  domani connect myapp.dev --provider google-workspace  # connect Google Workspace
  domani connect myapp.dev vercel --dry-run             # preview DNS changes`)
  .action(connect);

program
  .command("email [action] [arg2]")
  .description("Manage email: inbox lifecycle, mailboxes, send, forwarding, webhooks and setup")
  .addHelpText("after", `
Examples:
  domani email list                                 # list all mailboxes
  domani email create --domain myapp.dev --slug hi  # create hi@myapp.dev
  domani email inbox --from hi@myapp.dev            # view inbox
  domani email inbox --from hi@myapp.dev --kind person  # mail people wrote
  domani email folders hi@myapp.dev                 # folder counts
  domani email drafts hi@myapp.dev                  # messages being composed from this address
  domani email draft DRAFT_ID --from hi@myapp.dev   # one draft
  domani email archive hi@myapp.dev --message-ids m1,m2
  domani email spam MSG --from hi@myapp.dev         # to Spam, block the sender account-wide, offer domain and campaign
  domani email not-spam MSG --from hi@myapp.dev     # back to the Inbox, allow the sender account-wide
  domani email decisions MSG --from hi@myapp.dev    # why it is in its folder and has its kind, decision by decision
  domani email sender-rules                         # learned rules: blocks and allows, who and when
  domani email sender-rule-add --action block --match domain --value secure.net
  domani email sender-rule-add --action block --match campaign --from hi@myapp.dev --message-id MSG
  domani email sender-rule-remove RULE_ID           # remove a rule and put back what it moved
  domani email send --from hi@myapp.dev --to bob@x.com --subject "Hello" --text "Hi Bob"
  domani email send --from hi@myapp.dev --to bob@x.com --subject "Hi" --text "..." --send-at 2026-09-03T09:00:00Z
  domani email send --from hi@myapp.dev --to bob@x.com --text "Sure" --in-reply-to "<msg@x.com>"  # quotes the original by default
  domani email send --from hi@myapp.dev --to bob@x.com --text "Sure" --in-reply-to "<msg@x.com>" --no-quote
  domani email escalate hi@myapp.dev --message-id MSG --reason "refund over $500"
  domani email remind hi@myapp.dev --message-id MSG --at 2026-09-03T09:00:00Z --note "chase the invoice"
  domani email contacts --q acme                    # address book, auto-fed by traffic
  domani email contacts --order created             # full sync with --cursor: every contact once
  domani email tone hi@myapp.dev --set "lowercase, friendly, sign as Ada"
  domani email webhook hi@myapp.dev --url https://example.com/hook --authorization-env CURSOR_AUTH
  domani email webhook-test hi@myapp.dev              # one signed test; live inbound retries up to 3x
  domani email setup myapp.dev                      # setup email for domain
  domani email status myapp.dev                     # check email DNS health
  domani email delete --domain myapp.dev --slug hi  # delete mailbox
  domani email search "the invoice from tucows"     # by meaning and by words, every mailbox
  domani email threads --from hi@myapp.dev          # conversations, newest activity first
  domani email thread THREAD --from hi@myapp.dev    # one conversation, oldest first
  domani email label --from hi@myapp.dev --message-ids m1 --add billing,urgent
  domani email facts MSG --from hi@myapp.dev        # what the assistant established
  domani email extract MSG --from hi@myapp.dev --schema '{"type":"object","properties":{"total":{"type":"number"}}}'`)
  .option("--domain <domain>", "Domain name")
  .option("--slug <slug>", "Mailbox slug (local part before @)")
  .option("--query <text>", "Search text (for search; or pass it as the argument; --mode hybrid|semantic|keyword picks the ranking)")
  .option("--since <iso>", "Only mail or threads after this time (for search, threads, inbox)")
  .option("--until <iso>", "Only mail before this time (for search, inbox)")
  .option("--label <labels>", "Comma-separated labels, any of (for search, threads, inbox)")
  .option("--kind <kinds>", "Comma-separated mail kinds, any of: person, update, newsletter, promotion, code, report (for inbox)")
  .option("--add <labels>", "Labels to add (for label)")
  .option("--remove <labels>", "Labels to remove (for label; --set <labels> replaces every label)")
  .option("--schema <json>", "JSON schema of the fields to extract, inline or @file (for extract)")
  .option("--instructions <text>", "Guidance for the extraction (for extract)")
  .option("--thread-id <id>", "Thread ID (for thread; or pass it as the argument)")
  .option("--from <email>", "Sender address user@domain (alternative to --domain + --slug)")
  .option("--to <email>", "Recipient email address (for send)")
  .option("--cc <emails>", "CC recipients, comma-separated (for send)")
  .option("--bcc <emails>", "BCC recipients, comma-separated (for send)")
  .option("--subject <s>", "Email subject (for send)")
  .option("--title <s>", "Email subject (alias for --subject)")
  .option("--text <t>", "Email body text (for send)")
  .option("--body <t>", "Email body text (alias for --text)")
  .option("--send-at <iso>", "Schedule the send (ISO 8601, 30s to 30 days out); trash the message to cancel")
  .option("--message-id <id>", "Message ID (for escalate, remind, spam, not-spam, decisions, sender-rule-add)")
  .option("--reason <text>", "Why the human is needed (for escalate)")
  .option("--at <iso>", "Reminder time, ISO 8601 (for remind)")
  .option("--clear", "Clear the escalation flag, reminder, or tone notes")
  .option("--q <query>", "Filter contacts by address or name")
  .option("--order <order>", "Contacts order: recent (default) or created (stable, for a full sync with --cursor)")
  .option("--name <name>", "Contact display name (for contact-add)")
  .option("--notes <text>", "Contact notes (for contact-add)")
  .option("--set <text>", "Tone notes to set on the mailbox (for tone)")
  .option("--in-reply-to <message-id>", "Message-ID of email being replied to (for threading)")
  .option("--references <message-ids>", "Space-separated Message-ID chain (for threading)")
  .option("--no-quote", "With --in-reply-to, skip quoting the original message under the reply (on by default, in the local locale and time zone)")
  .option("--url <url>", "Webhook URL (for webhook)")
  .option("--events <list>", "Comma-separated webhook events: email.received plus delivery verdicts on outbound mail (email.delivered, email.bounced, email.failed, email.suppressed, email.complained, email.delayed); omit to keep the current subscription")
  .option("--authorization-env <name>", "Read the webhook Authorization value from this environment variable")
  .option("--api-key-env <name>", "Read the webhook X-API-Key value from this environment variable")
  .option("--clear-headers", "Clear custom webhook auth headers (requires --url)")
  .option("--forward-to <email>", "Email address to forward inbound emails to (for forward)")
  .option("--direction <dir>", "Filter messages: in or out")
  .option("--folder <folder>", "System folder: inbox, archive, sent, spam, trash")
  .option("--view <view>", "Virtual view: starred, all, or needs_human")
  .option("--message-ids <ids>", "Comma-separated message IDs for lifecycle actions")
  .option("--mailbox-ids <ids>", "Comma-separated mailbox IDs for shared inbox work")
  .option("--workspace <id>", "Create the mailbox inside this workspace (owner-only)")
  .option("--thread-key <key>", "Stable email thread key")
  .option("--thread-aliases <keys>", "Comma-separated legacy thread keys returned by the inbox")
  .option("--status <status>", "Workflow status: open, waiting, or closed")
  .option("--assigned <filter>", "Assignment filter: mine, unassigned, or all")
  .option("--assignee-type <type>", "Assignee type: member, token, or agent")
  .option("--assignee-id <id>", "Assignee ID")
  .option("--conversation-id <id>", "Conversation state ID")
  .option("--note <text>", "Private note text")
  .option("--if-version <number>", "Conversation version for compare-and-set updates")
  .option("--idempotency-key <key>", "Stable retry key for mailbox lifecycle actions")
  .option("--confirm", "Block a sender you know, or a shared domain (for spam, sender-rule-add)")
  .option("--action <action>", "Sender rule: block or allow (for sender-rules, sender-rule-add)")
  .option("--match <match>", "Sender rule match: address, domain or campaign (for sender-rule-add)")
  .option("--value <value>", "Sender rule address or domain (for sender-rule-add)")
  .option("--keep-moved", "Leave the mail a removed rule moved where it is (for sender-rule-remove)")
  .option("--client-id <id>", "Stable opaque ID for this app installation or agent process")
  .option("--lease-id <id>", "Compose lease returned by a presence heartbeat")
  .option("--mode <mode>", "Presence mode: viewing or composing")
  .option("--no-acquire-lease", "Advertise composing presence without acquiring the primary lease")
  .option("--limit <n>", "Limit results")
  .option("--cursor <cursor>", "Opaque pagination or synchronization cursor")
  .option("--check", "Verify email DNS health (MX, SPF, DKIM, DMARC)")
  .option("--yes", "Confirm destructive actions such as mailbox deletion (required in non-interactive / --json mode)")
  .option("--dry-run", "Show what would happen without executing")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .action(email);

program
  .command("workspace [action]")
  .description("Manage shared workspaces, members, and mailbox access")
  .option("--id <id>", "Workspace ID")
  .option("--name <name>", "Workspace name")
  .option("--email <email>", "Collaborator email")
  .option("--role <role>", "Workspace role: admin or member")
  .option("--mailboxes <ids>", "Comma-separated mailbox IDs")
  .option("--mailbox-role <role>", "Mailbox role: viewer, responder, or manager")
  .option("--token <token>", "Invitation token")
  .option("--membership-id <id>", "Target workspace membership ID")
  .option("--invitation-id <id>", "Pending workspace invitation ID")
  .option("--transfer-id <id>", "Pending ownership transfer ID")
  .option("--mailbox-id <id>", "Mailbox ID to adopt into the workspace")
  .option("--subject <type:id>", "Access subject: human:id, agent:id, token:id, service:id, or group:id")
  .option("--resource <type:id>", "Access resource: mailbox:id or collection:id")
  .option("--profile <profile>", "Access profile: viewer, responder, manager, draft_only, or mail_client")
  .option("--principals <principals>", "Comma-separated group principals as type:id")
  .option("--group-id <id>", "Existing access group ID to replace")
  .option("--collection-id <id>", "Existing mailbox collection ID to replace")
  .option("--grant-id <id>", "Canonical access grant ID")
  .option("--apply", "Apply an access plan; the default is dry-run")
  .option("--expected-version <n>", "Expected grant version for conflict-safe reconciliation")
  .option("--ownership-disposition <mode>", "Offer ownership: unchanged or claim")
  .option("--creator-disposition <mode>", "After ownership claim: stay, stay_admin, or leave")
  .option("--billing-disposition <mode>", "Billing after offer: unchanged, sponsor, or transfer")
  .option("--plan <plan>", `${mailBrand.mailProductName} plan: mail_solo, mail_team, or mail_business`)
  .option("--no-open", "Do not open checkout in a browser")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .addHelpText("after", `
Examples:
  domani workspace list
  domani workspace create --name Acme
  domani workspace show --id ws_123
  domani workspace access --id ws_123
  domani workspace collection --id ws_123 --name Support --mailboxes mb_1,mb_2
  domani workspace group --id ws_123 --name Agents --principals agent:a_1,agent:a_2
  domani workspace access --id ws_123 --subject group:g_1 --resource collection:c_1 --profile responder --apply
  domani workspace offer --id ws_123 --email person@example.com --mailboxes mb_1,mb_2 --profile responder
  domani workspace rename --id ws_123 --name "Customer support"
  domani workspace invite --id ws_123 --email person@example.com --mailboxes mb_1,mb_2
  domani workspace accept --token <invitation-token>
  domani workspace grant --id ws_123 --mailbox-id mb_1 --membership-id mem_1 --role responder
  domani workspace transfer --id ws_123 --membership-id mem_123
  domani workspace accept-ownership --token <ownership-token>
  domani workspace adopt-mailbox --id ws_123 --mailbox-id mb_123
  domani workspace checkout --id ws_123 --plan mail_team`)
  .action(workspace);

program
  .command("dns [domain] [action] [type] [name] [value]")
  .description("Manage DNS records (get/set/add/delete/snapshot/restore)")
  .option("--type <type>", "Record type: A, AAAA, CNAME, MX, TXT, NS, SRV")
  .option("--name <name>", "Record name (e.g. www, @, _dmarc)")
  .option("--value <value>", "Record value")
  .option("--file <path>", "Snapshot file path (for restore)")
  .option("--yes", "Confirm destructive DNS deletions (required in non-interactive / --json mode)")
  .option("--dry-run", "Show what would happen without executing")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .addHelpText("after", `
Examples:
  domani dns myapp.dev get                                          # list all records
  domani dns myapp.dev set --type A --name @ --value 76.76.21.21    # replace the @ A records with this one
  domani dns myapp.dev add --type A --name @ --value 76.76.21.22    # add a second @ A record, keep the others
  domani dns myapp.dev set --type CNAME --name www --value cname.vercel-dns.com
  domani dns myapp.dev delete --type A --name @                     # delete every @ A record
  domani dns myapp.dev snapshot                                     # export DNS as JSON
  domani dns myapp.dev restore --file dns-backup.json               # restore from snapshot`)
  .action(dns);

program
  .command("nameservers [domain] [ns...]")
  .alias("ns")
  .description("Get or set nameservers (--reset for defaults)")
  .option("--set <ns>", "Comma-separated nameservers to set")
  .option("--reset", "Reset to registrar default nameservers")
  .option("--dry-run", "Show what would happen without executing")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .action(nameservers);

program
  .command("settings [domain]")
  .description("View or update domain settings (auto-renew, WHOIS privacy, security lock)")
  .option("--auto-renew <on|off>", "Enable or disable auto-renew")
  .option("--whois-privacy <on|off>", "Enable or disable WHOIS privacy")
  .option("--security-lock <on|off>", "Lock or unlock domain transfers")
  .option("--dry-run", "Show what would happen without executing")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .addHelpText("after", `
Examples:
  domani settings myapp.dev                         # view current settings
  domani settings myapp.dev --auto-renew on         # enable auto-renew
  domani settings myapp.dev --whois-privacy on      # enable WHOIS privacy
  domani settings myapp.dev --security-lock off     # unlock for transfer`)
  .action(settings);

program
  .command("auth-code [domain]")
  .description("Get EPP auth code to transfer domain to another registrar")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .action(authCode);

program
  .command("transfer-away [domain]")
  .description("Check status of an outbound domain transfer")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .action(transferAway);

program
  .command("contact [action]")
  .description("View or set WHOIS contact info (optional for purchases, required for transfers)")
  .addHelpText("after", `
Examples:
  domani contact                        # view current contact info
  domani contact set --first-name John --last-name Doe --address1 "123 Main St" \\
    --city "San Francisco" --state CA --postal-code 94102 --country US --phone +1.5551234567 --email john@example.com`)
  .option("--first-name <name>", "First name (for set)")
  .option("--last-name <name>", "Last name (for set)")
  .option("--org-name <name>", "Organization name (for set, optional)")
  .option("--address1 <addr>", "Address line 1 (for set)")
  .option("--address2 <addr>", "Address line 2 (for set, optional)")
  .option("--city <city>", "City (for set)")
  .option("--state <state>", "State/Province (for set)")
  .option("--postal-code <code>", "Postal/ZIP code (for set)")
  .option("--country <code>", "Country code ISO 3166-1 alpha-2 (for set)")
  .option("--phone <phone>", "Phone +CC.NUMBER (for set)")
  .option("--email <email>", "Contact email (for set)")
  .option("--dry-run", "Show what would happen without executing")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .action(contact);

program
  .command("parking [domain] [action] [value]")
  .description("Manage parking page (enable/disable/price)")
  .option("--dry-run", "Show what would happen without executing")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .addHelpText("after", `
Examples:
  domani parking myapp.dev                  # view parking status
  domani parking myapp.dev enable           # enable parking page
  domani parking myapp.dev disable          # disable parking page
  domani parking myapp.dev price 500        # set for-sale price to $500`)
  .action(parking);

program
  .command("analytics [domain]")
  .alias("stats")
  .description("View parking analytics (views, inquiries, conversion)")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .action(analytics);

program
  .command("webhooks [action]")
  .alias("webhook")
  .description("Manage webhook endpoints (list/create/update/delete/deliveries/replay/events)")
  .addHelpText("after", `
Examples:
  domani webhooks list
  domani webhooks create --url https://example.com/hook --events domain.purchased,domain.expiring
  domani webhooks create --url https://example.com/hook --events email.received --authorization-env CURSOR_AUTH
  domani webhooks update --webhook-id wh_abc --active off
  domani webhooks update --webhook-id wh_abc --clear-headers
  domani webhooks delete --webhook-id wh_abc
  domani webhooks deliveries --webhook-id wh_abc
  domani webhooks replay --webhook-id wh_abc --delivery-id del_abc --idempotency-key incident-2026-07-25
  domani webhooks events                                # list available event types`)
  .option("--url <url>", "Webhook HTTPS URL")
  .option("--events <events>", "Comma-separated event types")
  .option("--webhook-id <id>", "Webhook ID (for update/delete/deliveries)")
  .option("--delivery-id <id>", "Webhook delivery ID (for replay)")
  .option("--idempotency-key <key>", "Stable idempotency key (for replay)")
  .option("--active <on|off>", "Enable or disable webhook")
  .option("--authorization-env <name>", "Read the webhook Authorization value from this environment variable")
  .option("--api-key-env <name>", "Read the webhook X-API-Key value from this environment variable")
  .option("--clear-headers", "Clear custom webhook auth headers")
  .option("--limit <n>", "Limit deliveries returned")
  .option("--dry-run", "Show what would happen without executing")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .action(webhooks);

program
  .command("deals [id]")
  .description("List marketplace deals or view deal details")
  .option("--role <role>", "Filter by role: buyer or seller")
  .option("--status <status>", "Filter by status: active, completed, or all")
  .option("--limit <n>", "Deals per page (default 50, max 100)")
  .option("--cursor <cursor>", "Page cursor from the previous list (printed as More: --cursor ...)")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .addHelpText("after", `
Examples:
  domani deals                                  # list all your deals
  domani deals --role seller --status active     # your active sales
  domani deals --cursor <next_cursor>            # next page
  domani deals deal_abc123                       # view specific deal
  domani deals --json                            # machine-readable output`)
  .action(deals);

program
  .command("broker [action] [arg]")
  .description("Acquire a taken, unlisted domain (broker sources + negotiates on your behalf)")
  .option("--max-budget <amount>", "Your ceiling in USD for a request")
  .option("--status <status>", "Filter the list by status")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .addHelpText("after", `
Actions:
  request <domain>    ask domani to acquire a taken domain (commission-only)
  list (default)      list your acquisition requests
  status <id>         view one request's progress
  cancel <id>         cancel an active request

Examples:
  domani broker request dream.com --max-budget 5000
  domani broker                                  # list your requests
  domani broker status brq_abc123
  domani broker cancel brq_abc123`)
  .action((action, arg, options) => broker(action, arg, options));

program
  .command("follow <domain>")
  .description("Follow a taken domain for free: an alert in the app and by email at each step until it drops")
  .option("--dry-run", "Show what would happen without executing")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .addHelpText("after", `
Steps that raise an alert: expiring within 30 days, expired, redemption,
pending delete (drops in about 5 days), available again, listed for sale.
The step the name is at when you follow it raises none. Up to 50 names.

Examples:
  domani follow taken.com                        # follow it
  domani follow taken.com --json                 # where it stands, as JSON`)
  .action(follow);

program
  .command("unfollow <domain>")
  .description("Stop following a domain (a backorder on it is not affected)")
  .option("--dry-run", "Show what would happen without executing")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .action(unfollow);

program
  .command("watchlist")
  .alias("following")
  .description("List the domains you follow, with where each one stands")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .addHelpText("after", `
Examples:
  domani watchlist                               # the names you follow
  domani watchlist --json --fields watches       # machine-readable output`)
  .action(watchlist);

program
  .command("notifications")
  .alias("notifs")
  .description("View notifications or mark all as read")
  .option("--read", "Mark all notifications as read")
  .option("--unread", "Show only unread notifications")
  .option("--limit <n>", "Limit results")
  .option("--cursor <cursor>", "Page cursor from the previous list (printed as More: --cursor ...)")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .addHelpText("after", `
Examples:
  domani notifications --unread                  # what is new
  domani notifications --cursor <next_cursor>    # next page`)
  .action(notifications);

// ── Email shortcuts ───────────────────────────────────

program
  .command("send [arg2]")
  .description("Send an email - shortcut for: domani email send")
  .option("--from <email>", "Sender address user@domain")
  .option("--to <email>", "Recipient email address")
  .option("--cc <emails>", "CC recipients, comma-separated")
  .option("--bcc <emails>", "BCC recipients, comma-separated")
  .option("--subject <s>", "Email subject")
  .option("--title <s>", "Email subject (alias for --subject)")
  .option("--text <t>", "Email body text")
  .option("--body <t>", "Email body text (alias for --text)")
  .option("--in-reply-to <message-id>", "Message-ID of email being replied to")
  .option("--references <message-ids>", "Space-separated Message-ID chain")
  .option("--no-quote", "With --in-reply-to, skip quoting the original message under the reply (on by default)")
  .option("--domain <domain>", "Domain name")
  .option("--slug <slug>", "Mailbox slug")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .action((arg2, options) => email("send", arg2, options));

program
  .command("inbox [arg2]")
  .description("View email inbox - shortcut for: domani email inbox")
  .option("--from <email>", "Sender address user@domain")
  .option("--domain <domain>", "Domain name")
  .option("--slug <slug>", "Mailbox slug")
  .option("--direction <dir>", "Filter messages: in or out")
  .option("--limit <n>", "Limit results")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .action((arg2, options) => email("inbox", arg2, options));

program
  .command("agents [action] [slug]")
  .description("Agent identities: give an agent its own API key, list or revoke its keys")
  .addHelpText("after", `
Examples:
  domani agents list                                # your agent identities
  domani agents token dave --name "Dave on the pod" # mint a confined key for dave.domani.run
  domani agents tokens dave                         # the keys of dave
  domani agents revoke-token dave --token-id tok_1  # revoke one`)
  .option("--name <name>", "Key name (for token)")
  .option("--mailboxes <ids>", "Comma-separated mailbox IDs the key is confined to (for token)")
  .option("--token-id <id>", "Token ID (for revoke-token)")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .action((action, slug, options) => agents(action, slug, options));

program
  .command("mailbox [action] [target]")
  .description("Connected inboxes: connect Gmail or any inbox by forwarding, read the connection, import older mail, disconnect")
  .addHelpText("after", `
Examples:
  domani mailbox providers                             # which providers this server can connect
  domani mailbox connect gmail                         # the last 24 hours, then new mail as it arrives
  domani mailbox connect gmail --window 30d            # or --since 2026-06-01
  domani mailbox connect outlook --window 7d           # an Outlook inbox through Microsoft Graph
  domani mailbox connect forwarding --address me@outlook.com   # a forwarding rule at any provider
  domani mailbox verify me@outlook.com                 # send a probe through the rule
  domani mailbox connector someone@gmail.com           # status, import progress, the Gmail confirmation code
  domani mailbox import someone@gmail.com --since 2026-01-01   # widen the import
  domani mailbox disconnect someone@gmail.com          # remove your copies and the credential`)
  .option("--address <address>", "The inbox to connect by forwarding (for connect forwarding)")
  .option("--since <date>", "Import the mail received after this ISO date")
  .option("--window <window>", "A preset instead of --since: 24h (default), 7d, 30d, 1y")
  .option("--workspace <id>", "Workspace the mailbox belongs to (for connect)")
  .option("--no-open", "Do not open the browser (for connect)")
  .option("--wait", "Wait until the inbox is connected (for connect)")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .action((action, target, options) => mailbox(action, target, options));

// ── Introspection ──────────────────────────────────────

program
  .command("schema [command]")
  .description("Show command schemas for AI agent integration")
  .option("--json", "Output as JSON")
  .option("--fields <fields>", "Filter JSON output fields (comma-separated)")
  .action(schema);

// ── Utility ──────────────────────────────────────────

program
  .command("update")
  .description("Update domani CLI to the latest version")
  .option("--json", "Output as JSON (check version without updating)")
  .option("--yes", "Perform the update even in JSON/non-interactive mode")
  .action(update);

program
  .command("uninstall")
  .description("Remove domani CLI and config from this machine")
  .action(uninstall);

// ── Run ──────────────────────────────────────────────

(async () => {
  const versionCheck = checkVersion();

  await program.parseAsync();

  // Show update notice after command completes
  const result = await versionCheck;
  // Non-TTY runs are auto-switched to JSON mode, where plain `domani update`
  // is check-only - point those callers at the flag that actually updates.
  const updateCommand = process.stdout.isTTY ? "domani update" : "domani update --yes";
  if (result?.forced) {
    console.error(`\n  ${pc.red("!")} CLI v${CLI_VERSION} is no longer supported. Run ${pc.bold(updateCommand)} to upgrade to v${result.update}\n`);
    process.exit(1);
  } else if (result?.update) {
    console.error(`\n  ${pc.yellow("!")} Update available: ${pc.dim(CLI_VERSION)} ${pc.dim("→")} ${pc.green(result.update)}  Run ${pc.bold(updateCommand)}\n`);
  }
})();
