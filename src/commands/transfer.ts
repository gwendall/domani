import { apiRequest } from "../api.js";
import { text, isCancel } from "@clack/prompts";
import pc from "picocolors";
import { S, fmt, heading, row, blank, hintCommand, createSpinner, jsonOut, requireConfirm, dryRunOut, fail, asAccount } from "../ui.js";
import { actingAsLabel } from "../config.js";
import { requireValidDomain } from "../validate.js";
import { APP_DOMAIN } from "../brand.js";
import { waitForEligibility } from "../transfer-eligibility.js";
import { renderExitGuidance } from "../guidance.js";
import { acceptPriceHint, parseMaxPrice } from "../max-price.js";

const WATCH_INTERVAL_MS = 60_000;
const WATCH_MAX_ATTEMPTS = 1440; // 24h at one check per minute

export async function transfer(
  domain: string,
  options: { authCode?: string; authCodeEnv?: string; maxPrice?: string; yes?: boolean; watch?: boolean; dryRun?: boolean; json?: boolean; fields?: string }
): Promise<void> {
  requireValidDomain(domain, options);
  const maxPrice = parseMaxPrice(options.maxPrice, options);
  if (options.authCodeEnv) {
    const fromEnv = process.env[options.authCodeEnv]?.trim();
    if (!fromEnv) {
      fail(`Environment variable ${options.authCodeEnv} is not set or empty`, {
        hint: `Set ${options.authCodeEnv} before running domani transfer.`,
        code: "validation_error",
        json: options.json,
        fields: options.fields,
      });
    }
    options.authCode = fromEnv;
  }
  const s = createSpinner(!options.json);

  // Inspect registrar and DNS continuity before asking for an EPP code.
  s.start(`Planning safe adoption for ${fmt.domain(domain)}`);

  const checkRes = await apiRequest(`/api/domains/adoption-plan?domain=${encodeURIComponent(domain)}`);
  let check = await checkRes.json();

  if (!checkRes.ok) {
    s.stop("Check failed");
    fail(check.error, { hint: check.hint, status: checkRes.status, json: options.json, fields: options.fields });
  }

  if (!check.options?.transfer?.eligible) {
    s.stop(`${S.error} Not eligible`);
    const blocked = check.options?.transfer;

    if (options.watch && blocked?.eligible_at) {
      // Date-based wait (ICANN windows): the date is known, so polling adds
      // nothing - register the server watch and get notified when it arrives.
      const watchRes = await apiRequest("/api/domains/transfer-watch", {
        method: "POST",
        body: JSON.stringify({ domain }),
      });
      const watch = await watchRes.json();
      if (!watchRes.ok) {
        fail(watch.error || watch.message, { hint: watch.hint, status: watchRes.status, json: options.json, fields: options.fields });
      }
      if (options.json) {
        jsonOut(watch, options.fields);
        return;
      }
      heading("Transfer Watch Registered");
      row("Domain", fmt.domain(domain));
      row("Eligible from", watch.eligible_at || blocked.eligible_at);
      if (watch.hint) {
        blank();
        console.log(`  ${pc.dim(watch.hint)}`);
      }
      blank();
      return;
    }

    if (options.watch) {
      // Lock-based wait: no determinable date, the unlock propagates within
      // minutes of being flipped at the losing registrar - poll until it does.
      if (!options.json) {
        console.log(`  ${pc.dim(blocked?.reason || "Domain is not eligible for transfer yet.")}`);
        renderExitGuidance(blocked?.guidance);
        blank();
      }
      const w = createSpinner(!options.json);
      w.start(`Watching ${fmt.domain(domain)} until it becomes transferable (every 60s, Ctrl+C to stop)`);
      const outcome = await waitForEligibility<typeof check>({
        fetchPlan: async () => {
          const res = await apiRequest(`/api/domains/adoption-plan?domain=${encodeURIComponent(domain)}`);
          if (!res.ok) return null;
          return res.json();
        },
        isEligible: (plan) => !!plan.options?.transfer?.eligible,
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        intervalMs: WATCH_INTERVAL_MS,
        maxAttempts: WATCH_MAX_ATTEMPTS,
      });
      if (outcome.status !== "eligible") {
        w.stop(`${S.error} Watch ended`);
        fail(
          outcome.status === "timeout"
            ? "Domain did not become eligible within 24 hours."
            : "Gave up after repeated failures fetching the adoption plan.",
          {
            hint: "The transfer lock is disabled at the losing registrar; rerun with --watch once you have flipped it.",
            code: outcome.status === "timeout" ? "watch_timeout" : "watch_unreachable",
            json: options.json,
            fields: options.fields,
          },
        );
      }
      check = outcome.plan;
      w.stop(`${S.success} Now eligible for transfer`);
    } else {
      if (!options.json) renderExitGuidance(blocked?.guidance);
      const watchHint = blocked?.eligible_at
        ? `Eligible from ${blocked.eligible_at}. Rerun with --watch to register a server watch (email + webhook when the date arrives).`
        : "Fix the blocker above, then rerun - or rerun with --watch to poll until the domain becomes eligible and continue automatically.";
      const guidanceHint = options.json && blocked?.guidance
        ? ` The registrar exit playbook is in the adoption plan (options.transfer.guidance, \`domani adopt ${domain} --json\`).`
        : "";
      fail(blocked?.reason || "Domain is not eligible for transfer.", {
        hint: [watchHint + guidanceHint, ...(check.warnings?.length ? [check.warnings.join(" ")] : [])].join(" "),
        code: "not_eligible",
        json: options.json,
        fields: options.fields,
      });
    }
  } else {
    s.stop(`${S.success} Eligible for transfer`);
  }

  const transferPrice = typeof check.options?.transfer?.price === "number" ? check.options.transfer.price : undefined;
  if (maxPrice !== undefined && transferPrice !== undefined && transferPrice > maxPrice) {
    fail(`Transfer of ${domain} is $${transferPrice.toFixed(2)}, above --max-price $${maxPrice.toFixed(2)}. Nothing was charged.`, {
      code: "price_above_max",
      hint: acceptPriceHint(transferPrice),
      data: { price: transferPrice, max_price: maxPrice },
      json: options.json,
      fields: options.fields,
    });
  }

  if (options.dryRun) {
    return dryRunOut("transfer", {
      domain,
      eligible: true,
      price: check.options.transfer.price,
      currency: check.options.transfer.currency || "USD",
      ...(maxPrice !== undefined ? { max_price: maxPrice } : {}),
      includes_renewal: check.options.transfer.includes_renewal !== false,
      preserves_nameservers: true,
      migrates_dns: false,
      nameservers: check.current.nameservers,
      dns_provider: check.current.dns_provider,
      dnssec_enabled: check.current.dnssec_enabled,
      acting_as: actingAsLabel(),
    }, options.json, options.fields);
  }

  if (!options.yes && !options.json && process.stdout.isTTY) {
    heading("Transfer Safety Plan");
    row("Registrar", check.current.registrar || "Unknown");
    row("DNS provider", check.current.dns_provider);
    row("Nameservers", `${check.current.nameservers.length} preserved`);
    row("DNSSEC", check.current.dnssec_enabled ? pc.yellow("Enabled, DS will be verified") : "Not enabled");
    row("DNS migration", "Not requested");
    blank();
  }
  const price = check.options.transfer.price != null ? ` for ${fmt.price(check.options.transfer.price.toFixed(2))}` : "";
  const confirmed = await requireConfirm(
    `Transfer ${pc.bold(domain)} to ${APP_DOMAIN}${price}${asAccount()}? Nameservers stay unchanged and ${check.options.transfer.includes_renewal === false ? "no year is added: the domain keeps its expiry date" : "1 year is included"}.`,
    options,
    `Re-run with --yes to transfer ${domain} (or --dry-run to preview without charging).`,
  );
  if (!confirmed) return;

  if (!options.authCode) {
    if (options.json || !process.stdout.isTTY) {
      fail("--auth-code is required", {
        hint: "The safety plan passed. Get the EPP/auth code from the current registrar and retry.",
        code: "validation_error",
        json: options.json,
        fields: options.fields,
      });
    }
    // The auth code lives at the losing registrar; say where when we know.
    if (check.options?.transfer?.guidance) {
      console.log(`  ${pc.dim("Where to get it:")} ${check.options.transfer.guidance.auth_code}`);
    }
    const code = await text({
      message: "Enter the EPP/auth code from your current registrar:",
      validate: (value) => (!value || value.trim().length === 0 ? "Auth code is required" : undefined),
    });
    if (isCancel(code)) process.exit(0);
    options.authCode = code as string;
  }

  s.start(`Initiating transfer for ${fmt.domain(domain)}`);

  const res = await apiRequest("/api/domains/transfer", {
    method: "POST",
    body: JSON.stringify({ domain, auth_code: options.authCode }),
  });
  const data = await res.json();

  if (!res.ok) {
    s.stop("Transfer failed");
    fail(data.error || data.message, { hint: data.hint, fixUrl: data.setup_url || data.payment_options?.card?.setup_url, status: res.status, json: options.json, fields: options.fields });
  }

  s.stop(`${S.success} Transfer initiated`);

  if (options.json) {
    jsonOut(data, options.fields);
    return;
  }

  heading("Transfer Initiated");
  row("Domain", fmt.domain(data.domain));
  row("Status", pc.yellow(data.status || "pending"));
  if (data.price) row("Price", fmt.price(data.price) + pc.dim(` ${data.currency || "USD"}`));
  if (data.payment_method) row("Payment", data.payment_method);
  if (data.expires) row("Expires", new Date(data.expires).toLocaleDateString());
  if (data.hint) {
    blank();
    console.log(`  ${pc.dim(data.hint)}`);
  }
  blank();
  hintCommand("Check transfer progress:", `domani status ${data.domain}`);
  blank();
}
