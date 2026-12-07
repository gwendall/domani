import { apiRequest } from "../api.js";
import { APP_URL } from "../brand.js";
import pc from "picocolors";
import { select, text, isCancel } from "@clack/prompts";
import {
  S,
  fmt,
  heading,
  row,
  blank,
  table,
  hint,
  hintCommand,
  createSpinner,
  createProgressTable,
  sleep,
  jsonOut,
  dryRunOut,
  fail,
  requireConfirm,
} from "../ui.js";
import { requireValidDomain } from "../validate.js";
import { pickDomain } from "../prompt.js";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolveWebhookHeadersFromEnv, webhookHeaderNames } from "../webhook-headers.js";
import { notSpamCli, senderRuleAddCli, senderRuleRemoveCli, senderRulesCli, spamCli } from "./email-spam.js";
import { decisionsCli } from "./email-decisions.js";

/** Known subcommands (used for legacy detection) */
const SUBCOMMANDS = ["setup", "status", "remove", "list", "create", "delete", "send", "inbox", "folders", "drafts", "draft", "archive", "trash", "restore", "read", "unread", "star", "unstar", "webhook", "forward", "check", "connect", "work", "triage", "notes", "note", "activity", "changes", "coordination", "presence", "release-presence", "escalate", "remind", "contacts", "contact-add", "contact-remove", "tone", "search", "threads", "thread", "label", "facts", "extract", "spam", "not-spam", "decisions", "sender-rules", "sender-rule-add", "sender-rule-remove"];

/** Provider display names */
const PROVIDER_LABELS: Record<string, string> = {
  "google-workspace": "Google Workspace",
  fastmail: "Fastmail",
  proton: "Proton Mail",
};

type DnsRecord = {
  type: string;
  name: string;
  value: string;
  priority?: number;
  ttl?: number;
};

interface EmailOptions {
  domain?: string;
  slug?: string;
  check?: boolean;
  yes?: boolean;
  dryRun?: boolean;
  json?: boolean;
  fields?: string;
  to?: string;
  cc?: string;
  bcc?: string;
  subject?: string;
  title?: string;
  text?: string;
  url?: string;
  events?: string;
  forwardTo?: string;
  inReplyTo?: string;
  references?: string;
  direction?: string;
  folder?: string;
  view?: string;
  messageIds?: string;
  limit?: string;
  cursor?: string;
  body?: string;
  from?: string;
  mailboxIds?: string;
  threadKey?: string;
  threadAliases?: string;
  status?: string;
  assigned?: string;
  assigneeType?: string;
  assigneeId?: string;
  conversationId?: string;
  note?: string;
  ifVersion?: string;
  idempotencyKey?: string;
  clientId?: string;
  leaseId?: string;
  query?: string;
  since?: string;
  until?: string;
  label?: string;
  kind?: string;
  add?: string;
  remove?: string;
  schema?: string;
  instructions?: string;
  threadId?: string;
  mode?: string;
  acquireLease?: boolean;
  workspace?: string;
  authorizationEnv?: string;
  apiKeyEnv?: string;
  clearHeaders?: boolean;
  sendAt?: string;
  messageId?: string;
  reason?: string;
  at?: string;
  clear?: boolean;
  q?: string;
  order?: string;
  name?: string;
  notes?: string;
  set?: string;
  /** Quote the original under a reply (for send); default true, --no-quote opts out. */
  quote?: boolean;
  confirm?: boolean;
  action?: string;
  match?: string;
  value?: string;
  keepMoved?: boolean;
}

function recordCells(r: DnsRecord): string[] {
  return [
    pc.yellow(r.type),
    r.name,
    pc.cyan(r.value) + (r.priority ? pc.dim(` pri=${r.priority}`) : ""),
  ];
}

function providerLabel(name: string): string {
  return PROVIDER_LABELS[name] || name;
}

/**
 * Split a comma-separated recipient string into a trimmed, de-blanked list.
 * The send API accepts a single email string OR an array; a raw
 * "a@x.com,b@y.com" string fails email validation, so multi-recipient
 * to/cc/bcc must go over the wire as an array.
 */
export function parseRecipients(value?: string): string[] {
  return value ? value.split(",").map((s) => s.trim()).filter(Boolean) : [];
}

/** Wire form for a recipient field: single string when one, array when many. */
export function recipientField(list: string[]): string | string[] | undefined {
  if (list.length === 0) return undefined;
  return list.length === 1 ? list[0] : list;
}

/** Parse "user@domain" from arg2 into options.slug and options.domain */
function parseEmailArg(arg2: string | undefined, options: EmailOptions): void {
  if (arg2 && arg2.includes("@")) {
    const [slug, domain] = arg2.split("@", 2);
    if (!options.slug && slug) options.slug = slug;
    if (!options.domain && domain) options.domain = domain;
  }
}

/**
 * The domain for `email setup`/`email status`: --domain, or the bare domain
 * the help text documents as the positional argument ("domani email status
 * myapp.dev"). A "user@domain" arg2 is parseEmailArg's job, not this one.
 */
export function resolveDomainArg(arg2: string | undefined, options: Pick<EmailOptions, "domain">): string | undefined {
  if (options.domain) return options.domain;
  if (arg2 && !arg2.includes("@")) return arg2;
  return undefined;
}

async function requireDomain(options: EmailOptions): Promise<string> {
  if (options.domain) {
    requireValidDomain(options.domain, options);
    return options.domain;
  }
  return pickDomain();
}

// ── Main entry ──────────────────────────────────────

export async function email(
  action: string | undefined,
  arg2: string | undefined,
  options: EmailOptions,
): Promise<void> {
  // Legacy: `domani email example.com [provider]` or `domani email example.com --check`
  if (action && action.includes(".") && !SUBCOMMANDS.includes(action)) {
    if (options.check) return checkEmailHealth(action, !!options.json, options.fields);
    if (arg2) return connectProvider(action, arg2, !!options.json, options.fields);
    return interactiveProvider(action, !!options.json, options.fields);
  }

  // Parse user@domain shorthand from arg2 (e.g. `domani email create hello@example.com`)
  parseEmailArg(arg2, options);

  // --body is alias for --text, --title is alias for --subject
  if (options.body && !options.text) options.text = options.body;
  if (options.title && !options.subject) options.subject = options.title;
  // --from user@domain is alias for --domain + --slug
  if (options.from && options.from.includes("@")) {
    const [slug, domain] = options.from.split("@", 2);
    if (!options.slug && slug) options.slug = slug;
    if (!options.domain && domain) options.domain = domain;
  }

  switch (action) {
    case undefined:
      return listMailboxesCli(options);
    case "list":
      return listMailboxesCli(options);
    case "inbox":
      return messagesCli(options);
    case "folders":
      return foldersCli(options);
    case "drafts":
      return draftsCli(options);
    case "draft":
      return draftCli(arg2, options);
    case "archive":
    case "trash":
    case "restore":
    case "read":
    case "unread":
    case "star":
    case "unstar":
      return lifecycleActionCli(action, options);
    case "setup":
      options.domain = resolveDomainArg(arg2, options);
      return setupEmail(options);
    case "status":
      options.domain = resolveDomainArg(arg2, options);
      return emailStatusCli(options);
    case "remove":
      return removeEmail(options);
    case "create":
      return createMailboxCli(options);
    case "delete":
      return deleteMailboxCli(options);
    case "send":
      return sendEmailCli(options);
    case "webhook":
      return webhookCli(options);
    case "webhook-test":
      return webhookTestCli(options);
    case "forward":
      return forwardCli(options);
    case "work":
      return collaborationListCli(options);
    case "triage":
      return collaborationUpdateCli(options);
    case "note":
      return collaborationNoteCli(options);
    case "notes":
      return collaborationNotesCli(options);
    case "activity":
      return collaborationActivityCli(options);
    case "changes":
      return mailboxChangesCli(options);
    case "search":
      return searchMailCli(arg2, options);
    case "threads":
      return threadsCli(options);
    case "thread":
      return threadCli(arg2, options);
    case "label":
      return labelCli(options);
    case "facts":
      return factsCli(arg2, options);
    case "extract":
      return extractCli(arg2, options);
    case "spam": return spamCli(arg2, options);
    case "not-spam": return notSpamCli(arg2, options);
    case "decisions": return decisionsCli(arg2, options);
    case "sender-rules":
      return senderRulesCli(options);
    case "sender-rule-add":
      return senderRuleAddCli(options);
    case "sender-rule-remove":
      return senderRuleRemoveCli(arg2, options);
    case "coordination":
      return coordinationSnapshotCli(options);
    case "presence":
      return coordinationPresenceCli(options);
    case "release-presence":
      return coordinationReleaseCli(options);
    case "escalate":
      return escalateCli(options);
    case "remind":
      return remindCli(options);
    case "contacts":
      return contactsCli(options);
    case "contact-add":
      return contactAddCli(options);
    case "contact-remove":
      return contactRemoveCli(options);
    case "tone":
      return toneCli(options);
    case "check":
      return checkEmailHealth(options.domain || await pickDomain(), !!options.json, options.fields);
    case "connect":
      return connectProvider(options.domain || await pickDomain(), arg2 || undefined, !!options.json, options.fields);
    default:
      fail(`Unknown action: ${action}`, {
        hint: "Actions: list, inbox, folders, archive, trash, restore, read, unread, star, unstar, spam, not-spam, decisions, sender-rules, sender-rule-add, sender-rule-remove, create, delete, send, forward, webhook, webhook-test, work, triage, notes, note, activity, changes, coordination, presence, release-presence, setup, status, check, connect",
        code: "validation_error",
        json: options.json,
        fields: options.fields,
      });
  }
}

function coordinationLocator(options: EmailOptions) {
  const mailboxId = options.mailboxIds?.split(",").map((value) => value.trim()).filter(Boolean)[0];
  if (!mailboxId || !options.threadKey) {
    fail("Mailbox ID and thread key required", {
      hint: "Pass --mailbox-ids mb_1 --thread-key 'jmap:thread_1'",
      code: "validation_error",
      json: options.json,
      fields: options.fields,
    });
  }
  return { mailboxId, threadKey: options.threadKey };
}

async function coordinationSnapshotCli(options: EmailOptions): Promise<void> {
  const { mailboxId, threadKey } = coordinationLocator(options);
  const params = new URLSearchParams({ mailbox_id: mailboxId, thread_key: threadKey });
  const response = await apiRequest(`/api/email/collaboration/coordination?${params}`);
  const data = await response.json();
  if (!response.ok) fail(data.error || "Could not read coordination", { code: data.code || "api_error", json: options.json, fields: options.fields });
  if (options.json) return jsonOut(data, options.fields);
  heading("Conversation Coordination");
  row("Conversation", data.conversation_id);
  row("Reply version", String(data.reply_version));
  row("Presence", String(data.presence?.length || 0));
  row("Compose lease", data.compose_lease?.holder?.label || "none");
}

async function coordinationPresenceCli(options: EmailOptions): Promise<void> {
  const { mailboxId, threadKey } = coordinationLocator(options);
  if (!options.clientId) fail("Client ID required", { hint: "Pass a stable --client-id for this agent process or app installation", code: "validation_error", json: options.json, fields: options.fields });
  const mode = options.mode || "viewing";
  if (!["viewing", "composing"].includes(mode)) fail("Mode must be viewing or composing", { code: "validation_error", json: options.json, fields: options.fields });
  const response = await apiRequest("/api/email/collaboration/coordination", {
    method: "PUT",
    body: JSON.stringify({
      mailbox_id: mailboxId,
      thread_key: threadKey,
      client_id: options.clientId,
      mode,
      acquire_lease: options.acquireLease !== false,
    }),
  });
  const data = await response.json();
  if (!response.ok) fail(data.error || "Could not heartbeat presence", { code: data.code || "api_error", json: options.json, fields: options.fields });
  if (options.json) return jsonOut(data, options.fields);
  heading("Conversation Presence");
  row("Mode", mode);
  row("Reply version", String(data.reply_version));
  row("Lease ID", data.compose_lease?.lease_id || "none");
  row("Expires", data.compose_lease?.expires_at || data.presence?.find((entry: { client_id: string }) => entry.client_id === options.clientId)?.expires_at || "unknown");
}

async function coordinationReleaseCli(options: EmailOptions): Promise<void> {
  const { mailboxId, threadKey } = coordinationLocator(options);
  if (!options.clientId) fail("Client ID required", { hint: "Pass the same --client-id used for presence", code: "validation_error", json: options.json, fields: options.fields });
  const response = await apiRequest("/api/email/collaboration/coordination", {
    method: "DELETE",
    body: JSON.stringify({
      mailbox_id: mailboxId,
      thread_key: threadKey,
      client_id: options.clientId,
      lease_id: options.leaseId,
    }),
  });
  const data = await response.json();
  if (!response.ok) fail(data.error || "Could not release presence", { code: data.code || "api_error", json: options.json, fields: options.fields });
  if (options.json) return jsonOut(data, options.fields);
  heading("Conversation Presence");
  row("Released", options.clientId);
  row("Remaining presence", String(data.presence?.length || 0));
}

async function mailboxChangesCli(options: EmailOptions): Promise<void> {
  const mailboxId = options.mailboxIds?.split(",").map((value) => value.trim()).filter(Boolean)[0];
  if (!mailboxId) fail("Mailbox ID required", { hint: "Usage: domani email changes --mailbox-ids mb_1 [--cursor <opaque>]", code: "validation_error", json: options.json, fields: options.fields });
  const params = new URLSearchParams({ mailbox_id: mailboxId });
  if (options.cursor) params.set("cursor", options.cursor);
  if (options.limit) params.set("limit", options.limit);
  const response = await apiRequest(`/api/email/changes?${params}`);
  const data = await response.json();
  if (!response.ok) fail(data.error || data.message, { hint: data.hint, status: response.status, json: options.json, fields: options.fields });
  if (options.json) return jsonOut(data, options.fields);
  heading("Mailbox Changes");
  if (data.requires_full_sync) {
    row("Full sync", "Required");
    row("Baseline cursor", data.next_cursor);
    hint("Take a bounded mailbox snapshot, then call this command again with --cursor to replay concurrent changes.");
    return;
  }
  if (!data.changes.length) console.log(`  ${pc.dim("No changes since this cursor.")}`);
  else table(["Sequence", "Type", "Resource", "Created"], data.changes.map((item: { sequence: string; type: string; resource_type: string; resource_id: string | null; created_at: string }) => [
    item.sequence,
    item.type,
    `${item.resource_type}:${item.resource_id || "-"}`,
    item.created_at,
  ]), [12, 32, 40, 24]);
  row("Next cursor", data.next_cursor);
  if (data.has_more) hint("More changes are available; call again with the next cursor.");
}

function collectList(value: string | undefined): string[] {
  return (value || "").split(",").map((part) => part.trim()).filter(Boolean);
}

/** Search mail by meaning and by words across every mailbox you may read (AIP-10). */
async function searchMailCli(arg2: string | undefined, options: EmailOptions): Promise<void> {
  const query = (options.query || (arg2 && !arg2.includes("@") ? arg2 : undefined) || "").trim();
  if (!query) fail("Query required", { hint: 'Usage: domani email search "the invoice from tucows" [--from hi@myapp.dev] [--mode hybrid|semantic|keyword] [--limit 10] [--label billing]', code: "validation_error", json: options.json, fields: options.fields });
  const params = new URLSearchParams({ q: query });
  if (options.mode) params.set("mode", options.mode);
  if (options.limit) params.set("limit", options.limit);
  if (options.slug && options.domain) params.set("mailbox", `${options.slug}@${options.domain}`);
  if (options.folder) params.set("folder", options.folder);
  if (options.since) params.set("since", options.since);
  if (options.until) params.set("until", options.until);
  if (options.label) params.set("label", options.label);
  const response = await apiRequest(`/api/emails/search?${params}`);
  const data = await response.json();
  if (!response.ok) fail(data.error || data.message, { hint: data.hint, status: response.status, json: options.json, fields: options.fields });
  if (options.json) return jsonOut(data, options.fields);
  heading(`Search: ${query}`);
  if (!data.results.length) { console.log(`  ${pc.dim(data.hint || "No mail matches this search.")}`); return; }
  table(["Why", "From", "Subject", "Mailbox", "Message"], data.results.map((hit: { why: string; message: { from: string; subject: string | null; mailbox: string; id: string } }) => [
    hit.why, hit.message.from.slice(0, 28), (hit.message.subject || "").slice(0, 44), hit.message.mailbox.slice(0, 28), hit.message.id,
  ]), [8, 30, 46, 30, 28]);
  hint(`${data.results.length} result${data.results.length === 1 ? "" : "s"} in ${data.took_ms} ms, mode ${data.mode}. Open one with: domani email thread <thread_id> --from <mailbox>`);
}

/** The conversations of a mailbox, newest activity first (AIP-13). */
async function threadsCli(options: EmailOptions): Promise<void> {
  const { address } = requireAddress(options, "Usage: domani email threads --from hi@myapp.dev [--folder inbox] [--since <iso>] [--limit 25] [--cursor <cursor>] [--label billing]");
  const params = new URLSearchParams();
  if (options.folder) params.set("folder", options.folder);
  if (options.since) params.set("since", options.since);
  if (options.limit) params.set("limit", options.limit);
  if (options.cursor) params.set("cursor", options.cursor);
  if (options.label) params.set("label", options.label);
  const qs = params.toString();
  const response = await apiRequest(`/api/emails/${encodeURIComponent(address)}/threads${qs ? `?${qs}` : ""}`);
  const data = await response.json();
  // Keep the server's own code (e.g. INVALID_LIMIT for --limit over the cap)
  // instead of letting fail() guess a generic one from the HTTP status.
  if (!response.ok) fail(data.error || data.message, { code: data.code, hint: data.hint, status: response.status, json: options.json, fields: options.fields });
  if (options.json) return jsonOut(data, options.fields);
  heading(`Threads in ${address}`);
  if (!data.threads.length) { console.log(`  ${pc.dim("No conversations here.")}`); return; }
  table(["Messages", "Unread", "Subject", "With", "Last", "Thread"], data.threads.map((thread: { message_count: number; unread_count: number; subject: string | null; participants: string[]; last_message_at: string; id: string }) => [
    String(thread.message_count), String(thread.unread_count), (thread.subject || "").slice(0, 40), thread.participants.filter((p) => p !== address).join(", ").slice(0, 30), thread.last_message_at.slice(0, 16), thread.id,
  ]), [9, 7, 42, 32, 17, 28]);
  if (data.next_cursor) row("Next cursor", data.next_cursor);
}

/** One conversation, oldest message first. */
async function threadCli(arg2: string | undefined, options: EmailOptions): Promise<void> {
  const threadId = options.threadId || (arg2 && !arg2.includes("@") ? arg2 : undefined);
  const { address } = requireAddress(options, "Usage: domani email thread <thread_id> --from hi@myapp.dev");
  if (!threadId) fail("Thread ID required", { hint: "Usage: domani email thread <thread_id> --from hi@myapp.dev", code: "validation_error", json: options.json, fields: options.fields });
  const response = await apiRequest(`/api/emails/${encodeURIComponent(address)}/threads/${encodeURIComponent(threadId!)}`);
  const data = await response.json();
  if (!response.ok) fail(data.error || data.message, { hint: data.hint, status: response.status, json: options.json, fields: options.fields });
  if (options.json) return jsonOut(data, options.fields);
  heading(data.subject || "Conversation");
  row("Messages", String(data.message_count)); row("Unread", String(data.unread_count)); row("With", data.participants.join(", "));
  for (const message of data.messages as Array<{ id: string; direction: string; from: string; created_at: string; text: string | null; labels?: string[] }>) {
    console.log(`
  ${pc.bold(message.direction === "out" ? "→" : "←")} ${message.from}  ${pc.dim(message.created_at.slice(0, 16))}${message.labels?.length ? `  ${pc.dim(`[${message.labels.join(", ")}]`)}` : ""}  ${pc.dim(message.id)}`);
    if (message.text) console.log(`    ${message.text.replace(/\s+/g, " ").trim().slice(0, 300)}`);
  }
}

/**
 * The draft ID for `email draft`: the positional arg2, unless it looks like
 * an email address (a bare "user@domain" belongs to --from, not here).
 */
export function resolveDraftIdArg(arg2: string | undefined): string | undefined {
  return arg2 && !arg2.includes("@") ? arg2 : undefined;
}

/** One draft being composed to send from this mailbox, scoped by its `from` address. */
async function draftCli(arg2: string | undefined, options: EmailOptions): Promise<void> {
  const draftId = resolveDraftIdArg(arg2);
  const { address } = requireAddress(options, "Usage: domani email draft <draft_id> --from hi@myapp.dev");
  if (!draftId) fail("Draft ID required", { hint: "Usage: domani email draft <draft_id> --from hi@myapp.dev", code: "validation_error", json: options.json, fields: options.fields });
  const response = await apiRequest(`/api/emails/${encodeURIComponent(address)}/drafts/${encodeURIComponent(draftId!)}`);
  const data = await response.json();
  if (!response.ok) fail(data.error || data.message, { hint: data.hint, status: response.status, json: options.json, fields: options.fields });
  if (options.json) return jsonOut(data, options.fields);
  heading(data.subject || "(no subject)");
  row("From", data.from || "-");
  row("To", (data.to || []).map((r: { address: string }) => r.address).join(", ") || "-");
  if (data.cc?.length) row("Cc", data.cc.map((r: { address: string }) => r.address).join(", "));
  row("Updated", data.updated_at.slice(0, 16));
  if (data.text) console.log(`
  ${data.text.replace(/\s+/g, " ").trim().slice(0, 500)}`);
}

/** Add, remove or replace the labels of messages (AIP-14). */
async function labelCli(options: EmailOptions): Promise<void> {
  const { address } = requireAddress(options, "Usage: domani email label --from hi@myapp.dev --message-ids m1,m2 --add billing[,urgent] [--remove old] | --set a,b");
  const messageIds = collectList(options.messageIds);
  const add = collectList(options.add); const remove = collectList(options.remove); const set = options.set === undefined ? undefined : collectList(options.set);
  if (!messageIds.length || (!add.length && !remove.length && set === undefined)) fail("Message IDs and labels required", { hint: "Usage: domani email label --from hi@myapp.dev --message-ids m1,m2 --add billing[,urgent] [--remove old] | --set a,b", code: "validation_error", json: options.json, fields: options.fields });
  const body: Record<string, unknown> = { message_ids: messageIds, action: "label", idempotency_key: options.idempotencyKey || randomUUID() };
  if (add.length) body.add = add;
  if (remove.length) body.remove = remove;
  if (set !== undefined) body.set = set;
  const response = await apiRequest(`/api/emails/${encodeURIComponent(address)}/messages/actions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) fail(data.error || data.message, { hint: data.hint, status: response.status, json: options.json, fields: options.fields });
  if (options.json) return jsonOut(data, options.fields);
  const results = (data.results || []) as Array<{ message_id: string; ok: boolean; changed?: boolean; error?: { message: string } }>;
  heading("Labels");
  table(["Message", "Result"], results.map((result) => [result.message_id, result.ok ? (result.changed ? "updated" : "unchanged") : result.error?.message || "failed"]), [30, 40]);
}

/** What the assistant established about a message (AIP-15). */
async function factsCli(arg2: string | undefined, options: EmailOptions): Promise<void> {
  const messageId = options.messageIds || (arg2 && !arg2.includes("@") ? arg2 : undefined);
  const { address } = requireAddress(options, "Usage: domani email facts <message_id> --from hi@myapp.dev");
  if (!messageId) fail("Message ID required", { hint: "Usage: domani email facts <message_id> --from hi@myapp.dev", code: "validation_error", json: options.json, fields: options.fields });
  const response = await apiRequest(`/api/emails/${encodeURIComponent(address)}/messages/${encodeURIComponent(messageId!)}/facts`);
  const data = await response.json();
  if (!response.ok) fail(data.error || data.message, { hint: data.hint, status: response.status, json: options.json, fields: options.fields });
  if (options.json) return jsonOut(data, options.fields);
  heading("Facts");
  if (!data.analysed) { row("Analysed", "no"); row("Reason", data.reason); hint(data.reason === "not_enabled" ? "Enable the mailbox in the assistant: domani assistant set --enable --mailboxes <id>" : "The analysis has not happened yet; try again in a minute."); return; }
  row("Analysis", `${data.analysis.id} (${data.analysis.generated_at.slice(0, 16)}, ${data.analysis.coverage})`);
  if (data.facts.length) table(["Subject", "Predicate", "Value", "Basis"], data.facts.map((fact: { subject: string | null; predicate: string | null; value: { value: string | null; currency: string | null } | null; object: string | null; basis: string | null }) => [
    (fact.subject || "").slice(0, 28), (fact.predicate || "").slice(0, 28), `${fact.value?.value ?? fact.object ?? ""}${fact.value?.currency ? ` ${fact.value.currency}` : ""}`.slice(0, 32), fact.basis || "",
  ]), [30, 30, 34, 18]);
  else console.log(`  ${pc.dim("No claim recorded.")}`);
  for (const loop of data.commitments as Array<{ who: string; what: string }>) row("Promised", `${loop.who}: ${loop.what}`);
  for (const loop of data.expectations as Array<{ who: string; what: string }>) row("Awaited", `${loop.who}: ${loop.what}`);
}

/** Extract the fields you need from a message with your own schema (AIP-16). */
async function extractCli(arg2: string | undefined, options: EmailOptions): Promise<void> {
  const messageId = options.messageIds || (arg2 && !arg2.includes("@") ? arg2 : undefined);
  const usage = 'Usage: domani email extract <message_id> --from hi@myapp.dev --schema \'{"type":"object","properties":{"total":{"type":"number"}}}\' [--instructions "amounts in EUR"]  (or --schema @fields.json)';
  const { address } = requireAddress(options, usage);
  if (!messageId || !options.schema) fail("Message ID and --schema required", { hint: usage, code: "validation_error", json: options.json, fields: options.fields });
  let schema: unknown;
  try {
    const raw = options.schema!.startsWith("@") ? readFileSync(options.schema!.slice(1), "utf8") : options.schema!;
    schema = JSON.parse(raw);
  } catch (error) {
    fail("Schema must be JSON (inline or @file)", { hint: error instanceof Error ? error.message : String(error), code: "validation_error", json: options.json, fields: options.fields });
  }
  const response = await apiRequest(`/api/emails/${encodeURIComponent(address)}/messages/${encodeURIComponent(messageId!)}/extract`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ schema, ...(options.instructions ? { instructions: options.instructions } : {}) }) });
  const data = await response.json();
  if (!response.ok) fail(data.error || data.message, { hint: data.hint, status: response.status, json: options.json, fields: options.fields });
  if (options.json) return jsonOut(data, options.fields);
  heading("Extraction");
  row("Confidence", String(data.confidence)); row("Cached", data.cached ? "yes" : "no"); row("Model", data.model);
  for (const [key, value] of Object.entries(data.data as Record<string, unknown>)) row(key, value === null ? pc.dim("null") : typeof value === "object" ? JSON.stringify(value) : String(value));
  for (const quote of data.evidence_quotes as string[]) console.log(`  ${pc.dim(`"${quote.slice(0, 120)}"`)}`);
}

async function collaborationListCli(options: EmailOptions): Promise<void> {
  const mailboxIds = (options.mailboxIds || "").split(",").map((value) => value.trim()).filter(Boolean);
  if (!mailboxIds.length) fail("Mailbox IDs required", { hint: "Usage: domani email work --mailbox-ids mb_1,mb_2", code: "validation_error", json: options.json, fields: options.fields });
  const params = new URLSearchParams({ mailbox_ids: mailboxIds.join(",") });
  if (options.status) params.set("status", options.status);
  if (options.assigned) params.set("assigned", options.assigned);
  if (options.limit) params.set("limit", options.limit);
  const response = await apiRequest(`/api/email/work-queue?${params}`);
  const data = await response.json();
  if (!response.ok) fail(data.error || data.message, { hint: data.hint, status: response.status, json: options.json, fields: options.fields });
  if (options.json) return jsonOut(data, options.fields);
  heading("Shared Inbox Work");
  if (!data.items.length) return console.log(`  ${pc.dim("No conversations match this queue.")}`);
  table(["Thread", "Status", "Assignee", "Subject"], data.items.map((item: { thread_key: string; status: string; assignee: { label: string } | null; subject: string | null }) => [item.thread_key, item.status, item.assignee?.label || "Unassigned", item.subject || "(no subject)"]), [28, 10, 28, 48]);
  if (data.partial) hint("This is a bounded snapshot. Increase --limit or use the API scan_limit when you need a wider queue.");
}

async function collaborationUpdateCli(options: EmailOptions): Promise<void> {
  if (!options.mailboxIds || !options.threadKey) fail("Mailbox ID and thread key required", { hint: "Usage: domani email triage --mailbox-ids mb_1 --thread-key <key> --status closed", code: "validation_error", json: options.json, fields: options.fields });
  const assignee = options.assigneeId && options.assigneeType ? { type: options.assigneeType, id: options.assigneeId } : undefined;
  const response = await apiRequest("/api/email/collaboration", {
    method: "PATCH",
    body: JSON.stringify({
      mailbox_id: options.mailboxIds.split(",")[0],
      thread_key: options.threadKey,
      thread_aliases: options.threadAliases?.split(",").map((value) => value.trim()).filter(Boolean),
      status: options.status,
      assignee,
      version: options.ifVersion ? Number.parseInt(options.ifVersion, 10) : undefined,
    }),
  });
  const data = await response.json();
  if (!response.ok) fail(data.error || data.message, { hint: data.hint, status: response.status, json: options.json, fields: options.fields });
  if (options.json) return jsonOut(data, options.fields);
  heading("Conversation Updated"); row("Status", data.status); row("Assignee", data.assignee?.label || "Unassigned"); row("Version", data.version);
}

async function collaborationNoteCli(options: EmailOptions): Promise<void> {
  if (!options.conversationId || !options.note) fail("Conversation ID and note required", { hint: "Usage: domani email note --conversation-id conv_1 --note \"Waiting for finance\"", code: "validation_error", json: options.json, fields: options.fields });
  const response = await apiRequest(`/api/email/collaboration/${encodeURIComponent(options.conversationId)}/notes`, { method: "POST", body: JSON.stringify({ body: options.note }) });
  const data = await response.json();
  if (!response.ok) fail(data.error || data.message, { hint: data.hint, status: response.status, json: options.json, fields: options.fields });
  if (options.json) return jsonOut(data, options.fields);
  console.log(`${S.success} Private note added`);
}

async function collaborationNotesCli(options: EmailOptions): Promise<void> {
  if (!options.conversationId) fail("Conversation ID required", { hint: "Usage: domani email notes --conversation-id conv_1", code: "validation_error", json: options.json, fields: options.fields });
  const response = await apiRequest(`/api/email/collaboration/${encodeURIComponent(options.conversationId)}/notes`);
  const data = await response.json();
  if (!response.ok) fail(data.error || data.message, { hint: data.hint, status: response.status, json: options.json, fields: options.fields });
  if (options.json) return jsonOut(data, options.fields);
  heading("Private Notes");
  if (!data.notes.length) return console.log(`  ${pc.dim("No private notes yet.")}`);
  table(["Author", "Created", "Note"], data.notes.map((item: { author: { label: string }; created_at: string; body: string }) => [item.author.label, item.created_at, item.body]), [28, 24, 64]);
}

async function collaborationActivityCli(options: EmailOptions): Promise<void> {
  if (!options.conversationId) fail("Conversation ID required", { hint: "Usage: domani email activity --conversation-id conv_1", code: "validation_error", json: options.json, fields: options.fields });
  const response = await apiRequest(`/api/email/collaboration/${encodeURIComponent(options.conversationId)}/activity`);
  const data = await response.json();
  if (!response.ok) fail(data.error || data.message, { hint: data.hint, status: response.status, json: options.json, fields: options.fields });
  if (options.json) return jsonOut(data, options.fields);
  heading("Conversation Activity");
  if (!data.activity.length) return console.log(`  ${pc.dim("No activity yet.")}`);
  table(["Type", "Actor", "Created"], data.activity.map((item: { type: string; actor: { label: string }; created_at: string }) => [item.type, item.actor.label, item.created_at]), [36, 32, 24]);
}

// ── Setup ──────────────────────────────────────────

async function setupEmail(options: EmailOptions): Promise<void> {
  const domain = await requireDomain(options);
  if (options.dryRun) {
    return dryRunOut("email_setup", { domain }, options.json, options.fields);
  }
  const s = createSpinner(!options.json);
  s.start(`Setting up email on ${fmt.domain(domain)}`);

  const res = await apiRequest(`/api/domains/${encodeURIComponent(domain)}/email/setup`, {
    method: "POST",
  });
  const data = await res.json();

  if (!res.ok) {
    s.stop("Failed");
    fail(data.error || data.message, { hint: data.hint, status: res.status, json: options.json, fields: options.fields });
  }

  s.stop(`${S.success} Email ${data.status === "already_configured" ? "already configured" : "configured"}`);

  if (options.json) {
    jsonOut(data, options.fields);
    return;
  }

  if (data.records?.length) {
    blank();
    heading(`Email DNS Records ${fmt.domain(domain)}`);
    const rows = data.records.map((r: { type: string; name: string; value: string; status: string }) => [
      pc.yellow(r.type),
      r.name,
      r.value.length > 40 ? r.value.slice(0, 40) + "..." : r.value,
      r.status === "verified" || r.status === "created" ? pc.green(r.status) : pc.yellow(r.status),
    ]);
    table(["Type", "Name", "Value", "Status"], rows, [8, 28, 44, 12]);
  }

  blank();
  if (data.hint) hint(data.hint);
  hintCommand("Check status:", `domani email status --domain ${domain}`);
  blank();
}

// ── Status ────────────────────────────────────────

async function emailStatusCli(options: EmailOptions): Promise<void> {
  const domain = await requireDomain(options);
  const s = createSpinner(!options.json);
  s.start(`Checking email status for ${fmt.domain(domain)}`);

  const res = await apiRequest(`/api/domains/${encodeURIComponent(domain)}/email/status`);
  const data = await res.json();

  if (!res.ok) {
    s.stop("Failed");
    fail(data.error || data.message, { hint: data.hint, status: res.status, json: options.json, fields: options.fields });
  }

  s.stop(`${S.success} Status loaded`);

  if (options.json) {
    jsonOut(data, options.fields);
    return;
  }

  heading(`Email ${fmt.domain(domain)}`);
  row("Enabled", data.enabled ? pc.green("yes") : pc.dim("no"));
  if (data.enabled) {
    row("Verified", data.verified ? pc.green("yes") : pc.yellow("pending"));
    row("Mailboxes", String(data.mailbox_count));
  }
  blank();

  if (!data.enabled) {
    hintCommand("Set up email:", `domani email setup --domain ${domain}`);
    blank();
  } else if (!data.verified && data.records?.length) {
    console.log(`  ${pc.yellow("!")} Add these DNS records to verify:`);
    for (const r of data.records) {
      console.log(`    ${pc.yellow(r.type)} ${r.name} ${pc.dim("→")} ${r.value.length > 50 ? r.value.slice(0, 50) + "..." : r.value}`);
    }
    blank();
  }
}

// ── Remove ────────────────────────────────────────

async function removeEmail(options: EmailOptions): Promise<void> {
  const domain = await requireDomain(options);
  if (options.dryRun) {
    return dryRunOut("email_remove", { domain }, options.json, options.fields);
  }
  const s = createSpinner(!options.json);
  s.start(`Removing email from ${fmt.domain(domain)}`);

  const res = await apiRequest(`/api/domains/${encodeURIComponent(domain)}/email/setup`, {
    method: "DELETE",
  });
  const data = await res.json();

  if (!res.ok) {
    s.stop("Failed");
    fail(data.error || data.message, { hint: data.hint, status: res.status, json: options.json, fields: options.fields });
  }

  s.stop(`${S.success} Email disabled`);

  if (options.json) {
    jsonOut(data, options.fields);
    return;
  }

  if (data.mailboxes_deleted > 0) {
    console.log(`  ${pc.dim(`${data.mailboxes_deleted} mailbox(es) deleted.`)}`);
  }
  blank();
}

// ── List mailboxes ────────────────────────────────

async function listMailboxesCli(options: EmailOptions): Promise<void> {
  const s = createSpinner(!options.json);
  s.start("Loading mailboxes");

  const params = options.domain ? `?domain=${encodeURIComponent(options.domain)}` : "";
  const res = await apiRequest(`/api/emails${params}`);
  const data = await res.json();

  if (!res.ok) {
    s.stop("Failed");
    fail(data.error || data.message, { hint: data.hint, status: res.status, json: options.json, fields: options.fields });
  }

  const mboxes = data.mailboxes || [];
  s.stop(`${S.success} ${mboxes.length} mailbox(es)`);

  if (options.json) {
    jsonOut(data, options.fields);
    return;
  }

  if (mboxes.length === 0) {
    blank();
    console.log(`  ${pc.dim("No mailboxes.")}`);
    blank();
    hintCommand("Create one:", "domani email create hello@example.com");
    blank();
    return;
  }

  blank();
  heading("Mailboxes");
  const rows = mboxes.map((m: { address: string; message_count: number; webhook_url: string | null; created_at: string }) => [
    pc.cyan(m.address),
    String(m.message_count),
    m.webhook_url ? fmt.url(m.webhook_url) : pc.dim("-"),
    pc.dim(new Date(m.created_at).toLocaleDateString()),
  ]);
  table(["Address", "Messages", "Webhook", "Created"], rows, [32, 10, 36, 14]);
  blank();
}

// ── Create mailbox ────────────────────────────────

async function createMailboxCli(options: EmailOptions): Promise<void> {
  const domain = await requireDomain(options);
  if (options.dryRun) {
    return dryRunOut("email_create_mailbox", { domain, slug: options.slug, workspace_id: options.workspace }, options.json, options.fields);
  }

  let slug = options.slug;
  if (!slug && !options.json) {
    const input = await text({ message: `Email handle for @${domain}:`, placeholder: "hello" });
    if (isCancel(input)) process.exit(0);
    slug = input as string;
  }
  if (!slug) {
    fail("Slug required", { hint: `Usage: domani email create hello@${domain}`, code: "validation_error", json: options.json, fields: options.fields });
  }
  const address = `${slug}@${domain}`;

  const s = createSpinner(!options.json);
  s.start("Creating mailbox");

  let res = await apiRequest(`/api/emails`, {
    method: "POST",
    body: JSON.stringify({ address, workspace_id: options.workspace }),
  });
  let data = await res.json();

  // Domain not in account → show records + per-record progress tracking
  if (res.status === 202 && !options.json) {
    s.stop("");

    type DnsRecord = { type: string; name: string; value: string; priority?: number; note?: string };
    const txtRecord = data.txt_record;
    const emailRecords: DnsRecord[] = data.email_records || [];
    const allRecords: DnsRecord[] = [
      { type: "TXT", name: txtRecord?.name || "@", value: txtRecord?.value || "", note: "ownership proof" },
      ...emailRecords,
    ];

    // Show full values (copyable)
    blank();
    console.log(`  Add these records at your DNS provider:`);
    blank();
    for (const r of allRecords) {
      const pri = r.priority !== undefined ? `  ${pc.dim(`priority: ${r.priority}`)}` : "";
      const note = r.note ? `  ${pc.dim(`(${r.note})`)}` : "";
      console.log(`  ${pc.yellow(r.type)}  ${pc.bold(r.name)}${pri}${note}`);
      console.log(`  ${pc.dim("→")} ${pc.cyan(r.value)}`);
      blank();
    }
    hint("DNS propagation typically takes 5-30 minutes. Checking automatically...");
    blank();

    // Progress table - one row per record, updated individually
    const ptRows = allRecords.map((r) => ({
      cells: [pc.yellow(r.type), r.name, r.note ? pc.dim(`(${r.note})`) : ""],
      status: "pending" as const,
    }));
    const pt = createProgressTable(["Type", "Name", ""], ptRows, [6, 24, 16]);
    pt.start();

    // Phase 1: poll ownership (TXT) via POST /api/emails
    let attempts = 0;
    while (res.status === 202 && attempts < 60) {
      await sleep(15000);
      attempts++;
      res = await apiRequest(`/api/emails`, { method: "POST", body: JSON.stringify({ address, workspace_id: options.workspace }) });
      data = await res.json();
      if (res.status !== 202 && !res.ok) {
        pt.stop();
        fail(data.error || data.message, { hint: data.hint, status: res.status, json: options.json, fields: options.fields });
      }
    }
    if (res.status === 202) {
      pt.stop();
      fail("TXT record not detected after 15 minutes.", {
        hint: `Check the record is set, then retry: domani email create ${address}`,
        code: "timeout", json: options.json, fields: options.fields,
      });
    }
    // TXT ownership verified → mark first row done
    pt.markDone(0);

    // Phase 2: poll email DNS per-record via email/status
    const recordKey = (r: { type: string; name: string }) => `${r.type}:${r.name}`;
    const rowByKey = new Map<string, number>();
    allRecords.slice(1).forEach((r, i) => rowByKey.set(recordKey(r), i + 1));

    for (let i = 0; i < 60; i++) {
      await sleep(15000);
      const stRes = await apiRequest(`/api/domains/${encodeURIComponent(domain)}/email/status`);
      const stData = await stRes.json();
      if (stRes.ok && stData.records) {
        for (const r of stData.records) {
          if (r.status === "verified" || r.status === "created") {
            const idx = rowByKey.get(recordKey(r));
            if (idx !== undefined) pt.markDone(idx);
          }
        }
      }
      if (stRes.ok && stData.verified) break;
    }
    pt.stop();
    blank();
  }

  if (!res.ok) {
    s.stop("Failed");
    fail(data.error || data.message, { hint: data.hint, status: res.status, json: options.json, fields: options.fields });
  }

  s.stop(`${S.success} ${pc.cyan(data.address)} created`);

  if (options.json) {
    jsonOut(data, options.fields);
    return;
  }

  // Check if email DNS is fully propagated
  const statusRes = await apiRequest(`/api/domains/${encodeURIComponent(domain)}/email/status`);
  const statusData = await statusRes.json();
  blank();
  if (statusRes.ok && statusData.verified) {
    hintCommand("Read inbox:", `domani email inbox ${data.address}`);
    hintCommand("Web inbox:", `${APP_URL}/inbox?address=${encodeURIComponent(data.address)}`);
  } else {
    hintCommand("Check propagation:", `domani email status --domain ${domain}`);
    hintCommand("Web inbox:", `${APP_URL}/inbox?address=${encodeURIComponent(data.address)}`);
  }

  blank();
}

// ── Delete mailbox ────────────────────────────────

async function deleteMailboxCli(options: EmailOptions): Promise<void> {
  const domain = await requireDomain(options);
  if (!options.slug) {
    fail("Slug required", { hint: "Usage: domani email delete hello@example.com", code: "validation_error", json: options.json, fields: options.fields });
  }
  if (options.dryRun) {
    return dryRunOut("email_delete_mailbox", { domain, address: `${options.slug}@${domain}` }, options.json, options.fields);
  }

  const confirmed = await requireConfirm(
    `Delete mailbox ${pc.bold(`${options.slug}@${domain}`)} and all its messages permanently?`,
    options,
    `Re-run with --yes to permanently delete ${options.slug}@${domain} (or --dry-run to preview).`,
  );
  if (!confirmed) return;

  const s = createSpinner(!options.json);
  s.start(`Deleting ${options.slug}@${domain}`);

  const address = encodeURIComponent(`${options.slug}@${domain}`);
  const res = await apiRequest(
    `/api/emails/${address}`,
    { method: "DELETE", body: JSON.stringify({ confirm: true }) },
  );
  const data = await res.json();

  if (!res.ok) {
    s.stop("Failed");
    fail(data.error || data.message, { hint: data.hint, status: res.status, json: options.json, fields: options.fields });
  }

  s.stop(`${S.success} Mailbox deleted`);

  if (options.json) {
    jsonOut(data, options.fields);
    return;
  }

  console.log(`  ${pc.dim(`${data.address} and all messages deleted.`)}`);
  blank();
}

// ── Send email ────────────────────────────────────

/** The system's own locale and time zone, as the reply quote's default. */
export function systemLocale(): { locale: string; timeZone: string } {
  const resolved = Intl.DateTimeFormat().resolvedOptions();
  return { locale: resolved.locale, timeZone: resolved.timeZone };
}

/**
 * The POST .../send body for `domani email send`. A reply (--in-reply-to)
 * quotes the original underneath it by default, in the local machine's
 * locale and time zone, the way every normal mail client keeps the
 * conversation visible; --no-quote opts out. Quoting is never sent without
 * --in-reply-to - there is nothing for the server to quote.
 */
export function buildSendBody(options: EmailOptions): Record<string, unknown> {
  // Comma-separated to/cc/bcc go over the wire as arrays (see parseRecipients).
  const body: Record<string, unknown> = { to: recipientField(parseRecipients(options.to)) };
  const cc = recipientField(parseRecipients(options.cc));
  const bcc = recipientField(parseRecipients(options.bcc));
  if (cc) body.cc = cc;
  if (bcc) body.bcc = bcc;
  if (options.subject) body.subject = options.subject;
  if (options.text) body.text = options.text;
  if (options.inReplyTo) {
    body.in_reply_to = options.inReplyTo;
    if (options.quote !== false) {
      const { locale, timeZone } = systemLocale();
      body.quote_original = { locale, time_zone: timeZone };
    } else {
      body.quote_original = false;
    }
  }
  if (options.references) body.references = options.references;
  if (options.sendAt) body.send_at = options.sendAt;
  return body;
}

async function sendEmailCli(options: EmailOptions): Promise<void> {
  const domain = await requireDomain(options);
  if (!options.slug) {
    fail("Slug required", { hint: "Usage: domani email send hello@example.com --to user@test.com --subject \"Hi\" --body \"Hello\"", code: "validation_error", json: options.json, fields: options.fields });
  }
  if (!options.to) {
    fail("Recipient required", { hint: "Usage: domani email send hello@example.com --to user@test.com", code: "validation_error", json: options.json, fields: options.fields });
  }

  if (options.dryRun) {
    return dryRunOut("email_send", {
      from: `${options.slug}@${domain}`,
      to: options.to,
      subject: options.subject,
    }, options.json, options.fields);
  }

  const s = createSpinner(!options.json);
  s.start(`Sending from ${options.slug}@${domain}`);

  const body = buildSendBody(options);

  const sendAddress = encodeURIComponent(`${options.slug}@${domain}`);
  const res = await apiRequest(
    `/api/emails/${sendAddress}/send`,
    { method: "POST", body: JSON.stringify(body) },
  );
  const data = await res.json();

  if (!res.ok) {
    s.stop("Failed");
    const hint = data.code === "MONTHLY_LIMIT_EXCEEDED"
      ? `Run ${pc.cyan("domani upgrade")} to switch to Pro (10,000 emails/month).`
      : data.hint;
    fail(data.error || data.message, { hint, status: res.status, json: options.json, fields: options.fields });
  }

  const toStr = Array.isArray(data.to) ? data.to.join(", ") : data.to;
  s.stop(data.status === "scheduled"
    ? `${S.success} Scheduled for ${pc.cyan(options.sendAt || "")} to ${pc.cyan(toStr)} ${pc.dim("(trash the message before then to cancel)")}`
    : `${S.success} Sent to ${pc.cyan(toStr)}`);

  if (options.json) {
    jsonOut(data, options.fields);
    return;
  }
}

// ── Escalation, reminders, contacts, tone ─────────

function requireAddress(options: EmailOptions, usage: string): { domain: string; slug: string; address: string } {
  if (!options.slug || !options.domain) {
    fail("Mailbox address required", { hint: usage, code: "validation_error", json: options.json, fields: options.fields });
  }
  return { domain: options.domain!, slug: options.slug!, address: `${options.slug}@${options.domain}` };
}

async function messageActionRequest(
  path: string,
  body: Record<string, unknown>,
  options: EmailOptions,
  spinnerLabel: string,
  successLabel: (data: Record<string, unknown>) => string,
): Promise<void> {
  const s = createSpinner(!options.json);
  s.start(spinnerLabel);
  const res = await apiRequest(path, { method: "POST", body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) {
    s.stop("Failed");
    fail(data.error || data.message, { hint: data.hint, status: res.status, json: options.json, fields: options.fields });
  }
  s.stop(successLabel(data));
  if (options.json) jsonOut(data, options.fields);
}

async function escalateCli(options: EmailOptions): Promise<void> {
  const usage = 'Usage: domani email escalate hello@example.com --message-id MSG_ID [--reason "refund over $500"] [--clear]';
  const { address } = requireAddress(options, usage);
  if (!options.messageId) {
    fail("Message ID required", { hint: usage, code: "validation_error", json: options.json, fields: options.fields });
  }
  const body: Record<string, unknown> = {};
  if (options.reason) body.reason = options.reason;
  if (options.clear) body.clear = true;
  await messageActionRequest(
    `/api/emails/${encodeURIComponent(address)}/messages/${encodeURIComponent(options.messageId!)}/escalate`,
    body,
    options,
    options.clear ? "Clearing escalation" : "Flagging for a human",
    (data) => data.needs_human
      ? `${S.success} Flagged for a human ${pc.dim("(conversation held, email.escalated fired)")}`
      : `${S.success} Escalation cleared`,
  );
}

async function remindCli(options: EmailOptions): Promise<void> {
  const usage = 'Usage: domani email remind hello@example.com --message-id MSG_ID --at 2026-09-03T09:00:00Z [--note "chase the invoice"] [--clear]';
  const { address } = requireAddress(options, usage);
  if (!options.messageId) {
    fail("Message ID required", { hint: usage, code: "validation_error", json: options.json, fields: options.fields });
  }
  if (!options.at && !options.clear) {
    fail("Reminder time required", { hint: usage, code: "validation_error", json: options.json, fields: options.fields });
  }
  const body: Record<string, unknown> = {};
  if (options.at) body.remind_at = options.at;
  if (options.note) body.note = options.note;
  if (options.clear) body.clear = true;
  await messageActionRequest(
    `/api/emails/${encodeURIComponent(address)}/messages/${encodeURIComponent(options.messageId!)}/remind`,
    body,
    options,
    options.clear ? "Clearing reminder" : "Setting follow-up reminder",
    (data) => data.remind_at
      ? `${S.success} Reminder set for ${pc.cyan(String(data.remind_at))} ${pc.dim("(fires only if still unanswered)")}`
      : `${S.success} Reminder cleared`,
  );
}

/**
 * Query string for `email contacts`. --order created pages by creation time, a
 * key that never changes, so a full sync sees every contact exactly once; the
 * default (recent) order can skip a contact that gets mail during the scan.
 */
export function contactsQuery(options: Pick<EmailOptions, "q" | "limit" | "cursor" | "order">): string {
  const params = new URLSearchParams();
  if (options.q) params.set("q", options.q);
  if (options.limit) params.set("limit", options.limit);
  if (options.order) params.set("order", options.order);
  if (options.cursor) params.set("cursor", options.cursor);
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

async function contactsCli(options: EmailOptions): Promise<void> {
  const res = await apiRequest(`/api/contacts${contactsQuery(options)}`);
  const data = await res.json();
  if (!res.ok) {
    fail(data.error || data.message, { hint: data.hint, status: res.status, json: options.json, fields: options.fields });
  }
  if (options.json) {
    jsonOut(data, options.fields);
    return;
  }
  const contacts = (data.contacts || []) as { address: string; name: string | null; notes: string | null; message_count: number; last_direction: string | null; last_seen_at: string }[];
  if (contacts.length === 0) {
    console.log(pc.dim("No contacts yet. The address book fills itself as mail flows in and out."));
    return;
  }
  for (const c of contacts) {
    const name = c.name ? ` ${pc.dim(c.name)}` : "";
    const notes = c.notes ? ` ${pc.dim("-")} ${c.notes}` : "";
    console.log(`${pc.cyan(c.address)}${name} ${pc.dim(`(${c.message_count} msg${c.message_count !== 1 ? "s" : ""}, last ${c.last_direction || "-"})`)}${notes}`);
  }
  if (data.next_cursor) console.log(pc.dim(`More: --cursor ${data.next_cursor}`));
}

/** Contact address for contact-add/contact-remove: rebuilt from the user@domain arg. */
function contactAddress(options: EmailOptions, usage: string): string {
  if (options.slug && options.domain) return `${options.slug}@${options.domain}`;
  fail("Contact address required", { hint: usage, code: "validation_error", json: options.json, fields: options.fields });
  return "";
}

async function contactAddCli(options: EmailOptions): Promise<void> {
  const usage = 'Usage: domani email contact-add ada@example.com [--name "Ada"] [--notes "prefers short emails"]';
  const address = contactAddress(options, usage);
  const body: Record<string, unknown> = { address };
  if (options.name !== undefined) body.name = options.name;
  if (options.notes !== undefined) body.notes = options.notes;
  const res = await apiRequest("/api/contacts", { method: "POST", body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) {
    fail(data.error || data.message, { hint: data.hint, status: res.status, json: options.json, fields: options.fields });
  }
  if (options.json) {
    jsonOut(data, options.fields);
    return;
  }
  console.log(`${S.success} Contact ${pc.cyan(address)} saved.`);
}

async function contactRemoveCli(options: EmailOptions): Promise<void> {
  const usage = "Usage: domani email contact-remove ada@example.com";
  const address = contactAddress(options, usage);
  const res = await apiRequest(`/api/contacts/${encodeURIComponent(address)}`, { method: "DELETE" });
  const data = await res.json();
  if (!res.ok) {
    fail(data.error || data.message, { hint: data.hint, status: res.status, json: options.json, fields: options.fields });
  }
  if (options.json) {
    jsonOut(data, options.fields);
    return;
  }
  console.log(data.deleted ? `${S.success} Contact ${pc.cyan(address)} deleted.` : pc.dim(`No contact ${address}.`));
}

async function toneCli(options: EmailOptions): Promise<void> {
  const usage = 'Usage: domani email tone hello@example.com [--set "lowercase, friendly, sign as Ada"] [--clear]';
  const { address } = requireAddress(options, usage);
  const encoded = encodeURIComponent(address);
  if (options.set === undefined && !options.clear) {
    const res = await apiRequest(`/api/emails/${encoded}`);
    const data = await res.json();
    if (!res.ok) {
      fail(data.error || data.message, { hint: data.hint, status: res.status, json: options.json, fields: options.fields });
    }
    if (options.json) {
      jsonOut({ address, tone_notes: data.tone_notes ?? null }, options.fields);
      return;
    }
    console.log(data.tone_notes ? data.tone_notes : pc.dim(`No tone notes on ${address}. Set them with --set.`));
    return;
  }
  const res = await apiRequest(`/api/emails/${encoded}`, {
    method: "PATCH",
    body: JSON.stringify({ tone_notes: options.clear ? null : options.set }),
  });
  const data = await res.json();
  if (!res.ok) {
    fail(data.error || data.message, { hint: data.hint, status: res.status, json: options.json, fields: options.fields });
  }
  if (options.json) {
    jsonOut(data, options.fields);
    return;
  }
  console.log(options.clear ? `${S.success} Tone notes cleared on ${pc.cyan(address)}.` : `${S.success} Tone notes set on ${pc.cyan(address)}.`);
}

// ── List messages ─────────────────────────────────

/** Query string for `email inbox`: filters, the time window, and the page cursor. */
export function inboxQuery(options: Pick<EmailOptions, "direction" | "folder" | "view" | "limit" | "cursor" | "since" | "until" | "label" | "kind">): string {
  const params = new URLSearchParams();
  if (options.direction) params.set("direction", options.direction);
  if (options.folder) params.set("folder", options.folder);
  if (options.view) params.set("view", options.view);
  if (options.limit) params.set("limit", options.limit);
  if (options.since) params.set("since", options.since);
  if (options.until) params.set("until", options.until);
  if (options.label) params.set("label", options.label);
  if (options.kind) params.set("kind", options.kind);
  if (options.cursor) params.set("cursor", options.cursor);
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

async function messagesCli(options: EmailOptions): Promise<void> {
  const domain = await requireDomain(options);
  if (!options.slug) {
    fail("Slug required", { hint: "Usage: domani email inbox hello@example.com [--direction in|out] [--kind person,update] [--limit 20] [--cursor <next_cursor>]", code: "validation_error", json: options.json, fields: options.fields });
  }

  const qs = inboxQuery(options);

  const s = createSpinner(!options.json);
  s.start(`Loading messages for ${options.slug}@${domain}`);

  const inboxAddress = encodeURIComponent(`${options.slug}@${domain}`);
  const res = await apiRequest(
    `/api/emails/${inboxAddress}/messages${qs}`,
  );
  const data = await res.json();

  if (!res.ok) {
    s.stop("Failed");
    fail(data.error || data.message, { hint: data.hint, status: res.status, json: options.json, fields: options.fields });
  }

  const msgs = data.messages || [];

  if (options.json) {
    s.stop(`${S.success} ${msgs.length} message(s)`);
    jsonOut(data, options.fields);
    return;
  }

  if (msgs.length === 0) {
    s.stop(`${pc.dim("No messages")}`);
    return;
  }

  const plural = msgs.length > 1 ? "s" : "";
  s.stop(`${S.success} ${pc.cyan(`${options.slug}@${domain}`)} ${pc.dim("· " + msgs.length + " message" + plural)}`);

  for (const m of msgs as { direction: string; from: string; to: string; subject: string | null; text: string | null; created_at: string; kind?: string | null }[]) {
    const dir = m.direction === "in" ? `${pc.green("in ")}${m.kind ? ` ${pc.dim(m.kind.padEnd(10))}` : ""}` : pc.dim("out");
    const contact = m.direction === "in" ? m.from : m.to;
    const rawSubject = m.subject || "(no subject)";
    const date = pc.dim(new Date(m.created_at).toLocaleString());
    let titlePart = rawSubject;
    if (m.text) {
      const preview = m.text.replace(/\s+/g, " ").trim();
      const snippet = preview.length > 60 ? preview.slice(0, 60) + "…" : preview;
      titlePart = `${rawSubject} ${pc.dim("- " + snippet)}`;
    }
    console.log(`  ${dir}  ${contact.padEnd(30)} ${titlePart}  ${date}`);
  }

  if (data.next_cursor) console.log(pc.dim(`More: --cursor ${data.next_cursor}`));
}

async function foldersCli(options: EmailOptions): Promise<void> {
  const domain = await requireDomain(options);
  if (!options.slug) fail("Slug required", { hint: "Usage: domani email folders hello@example.com", code: "validation_error", json: options.json, fields: options.fields });
  const address = encodeURIComponent(`${options.slug}@${domain}`);
  const res = await apiRequest(`/api/emails/${address}/folders`);
  const data = await res.json();
  if (!res.ok) fail(data.error || data.message, { hint: data.hint, status: res.status, json: options.json, fields: options.fields });
  if (options.json) return jsonOut(data, options.fields);
  heading(`Folders for ${options.slug}@${domain}`);
  for (const folder of data.folders || []) row(folder.id, `${folder.total} total, ${folder.unread} unread`);
  for (const view of data.views || []) row(view.id, `${view.total} total, ${view.unread} unread`);
}

/** Messages being composed to send from this mailbox, newest edit first. */
async function draftsCli(options: EmailOptions): Promise<void> {
  const domain = await requireDomain(options);
  if (!options.slug) fail("Slug required", { hint: "Usage: domani email drafts hello@example.com", code: "validation_error", json: options.json, fields: options.fields });
  const address = encodeURIComponent(`${options.slug}@${domain}`);
  const res = await apiRequest(`/api/emails/${address}/drafts`);
  const data = await res.json();
  if (!res.ok) fail(data.error || data.message, { hint: data.hint, status: res.status, json: options.json, fields: options.fields });
  if (options.json) return jsonOut(data, options.fields);
  heading(`Drafts from ${options.slug}@${domain}`);
  const drafts = (data.drafts || []) as Array<{ id: string; to: Array<{ address: string }>; subject: string | null; text: string | null; updated_at: string }>;
  if (!drafts.length) { console.log(`  ${pc.dim("No drafts.")}`); return; }
  for (const d of drafts) {
    const to = d.to.map((r) => r.address).join(", ");
    const rawSubject = d.subject || "(no subject)";
    const preview = (d.text || "").replace(/\s+/g, " ").trim();
    const snippet = preview.length > 60 ? preview.slice(0, 60) + "…" : preview;
    console.log(`  ${pc.dim(d.updated_at.slice(0, 16))}  ${to.padEnd(30)} ${rawSubject}${snippet ? pc.dim(" - " + snippet) : ""}  ${pc.dim(d.id)}`);
  }
}

async function lifecycleActionCli(action: string, options: EmailOptions): Promise<void> {
  const domain = await requireDomain(options);
  if (!options.slug) fail("Slug required", { hint: `Usage: domani email ${action} hello@example.com --message-ids id1,id2`, code: "validation_error", json: options.json, fields: options.fields });
  const messageIds = (options.messageIds || "").split(",").map((id) => id.trim()).filter(Boolean);
  if (!messageIds.length) fail("Message IDs required", { hint: "Pass --message-ids id1,id2", code: "validation_error", json: options.json, fields: options.fields });
  const body: Record<string, unknown> = {
    message_ids: messageIds,
    idempotency_key: options.idempotencyKey || randomUUID(),
  };
  if (action === "archive" || action === "trash") Object.assign(body, { action: "move", destination: action === "archive" ? "archive" : "trash" });
  if (action === "restore") body.action = "restore";
  if (action === "read" || action === "unread") Object.assign(body, { action: "mark_read", read: action === "read" });
  if (action === "star" || action === "unstar") Object.assign(body, { action: "star", starred: action === "star" });
  if (options.dryRun) return dryRunOut("email_messages_action", { address: `${options.slug}@${domain}`, ...body }, options.json, options.fields);
  const address = encodeURIComponent(`${options.slug}@${domain}`);
  const res = await apiRequest(`/api/emails/${address}/messages/actions`, { method: "POST", body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok && res.status !== 207) fail(data.error || data.message, { hint: data.hint, status: res.status, json: options.json, fields: options.fields });
  if (options.json) return jsonOut(data, options.fields);
  const succeeded = (data.results || []).filter((result: { ok: boolean }) => result.ok).length;
  const failed = (data.results || []).length - succeeded;
  console.log(`${S.success} ${succeeded} updated${failed ? pc.yellow(`, ${failed} failed`) : ""}`);
  if (data.operation_id) {
    row("Operation", data.operation_id);
    row("Idempotency key", data.idempotency_key);
    if (data.idempotent_replay) row("Receipt", "replayed (no duplicate mutation)");
  }
}

// ── Set webhook ──────────────────────────────────

async function webhookCli(options: EmailOptions): Promise<void> {
  const domain = await requireDomain(options);
  if (!options.slug) {
    fail("Slug required", { hint: "Usage: domani email webhook hello@example.com --url https://...", code: "validation_error", json: options.json, fields: options.fields });
  }

  const address = `${options.slug}@${domain}`;
  const encodedAddress = encodeURIComponent(address);
  let headers: Record<string, string> | undefined;
  try {
    headers = resolveWebhookHeadersFromEnv(options);
  } catch (error) {
    fail(error instanceof Error ? error.message : "Invalid webhook headers", {
      hint: "Set the named environment variable, or remove the conflicting header option.",
      code: "validation_error",
      json: options.json,
      fields: options.fields,
    });
  }

  let events: string[] | undefined;
  if (options.events !== undefined) {
    events = options.events.split(",").map((e) => e.trim()).filter(Boolean);
    if (events.length === 0) {
      fail("--events needs at least one event", {
        hint: "Example: --events email.received,email.bounced,email.delivered",
        code: "validation_error",
        json: options.json,
        fields: options.fields,
      });
    }
    if (!options.url) {
      fail("--url is required when changing webhook events", {
        hint: "Pass the existing webhook URL together with --events.",
        code: "validation_error",
        json: options.json,
        fields: options.fields,
      });
    }
  }

  if (!options.url && headers !== undefined) {
    fail("--url is required when changing webhook auth headers", {
      hint: "Pass the existing webhook URL with --authorization-env, --api-key-env, or --clear-headers.",
      code: "validation_error",
      json: options.json,
      fields: options.fields,
    });
  }

  if (options.dryRun) {
    return dryRunOut("email_webhook", {
      address,
      webhook_url: options.url || null,
      ...(events !== undefined ? { events } : {}),
      ...(headers !== undefined ? { header_names: webhookHeaderNames(headers) } : {}),
    }, options.json, options.fields);
  }

  const s = createSpinner(!options.json);

  if (options.url) {
    s.start(`Setting webhook for ${address}`);
    const res = await apiRequest(
      `/api/emails/${encodedAddress}/webhook`,
      {
        method: "PUT",
        body: JSON.stringify({
          url: options.url,
          ...(headers !== undefined ? { headers } : {}),
          ...(events !== undefined ? { events } : {}),
        }),
      },
    );
    const data = await res.json();
    if (!res.ok) {
      s.stop("Failed");
      fail(data.error || data.message, { hint: data.hint, status: res.status, json: options.json, fields: options.fields });
    }
    s.stop(`${S.success} Webhook set`);
    if (options.json) { jsonOut(data, options.fields); return; }
    heading(`Mailbox ${data.address}`);
    row("Webhook", fmt.url(data.webhook_url));
    row("Events", data.events?.join(", ") || pc.dim("email.received"));
    row("Auth headers", data.header_names?.join(", ") || pc.dim("none"));
    row("Signing secret", pc.dim(data.signing_secret));
    blank();
  } else {
    s.start(`Removing webhook for ${address}`);
    const res = await apiRequest(
      `/api/emails/${encodedAddress}/webhook`,
      { method: "DELETE" },
    );
    const data = await res.json();
    if (!res.ok) {
      s.stop("Failed");
      fail(data.error || data.message, { hint: data.hint, status: res.status, json: options.json, fields: options.fields });
    }
    s.stop(`${S.success} Webhook removed`);
    if (options.json) { jsonOut(data, options.fields); return; }
    heading(`Mailbox ${data.address}`);
    row("Webhook", pc.dim("none"));
    blank();
  }
}

async function webhookTestCli(options: EmailOptions): Promise<void> {
  const domain = await requireDomain(options);
  if (!options.slug) {
    fail("Slug required", { hint: "Usage: domani email webhook-test hello@example.com", code: "validation_error", json: options.json, fields: options.fields });
  }
  const address = `${options.slug}@${domain}`;
  if (options.dryRun) return dryRunOut("email_webhook_test", { address }, options.json, options.fields);

  const spinner = createSpinner(!options.json);
  spinner.start(`Testing webhook for ${address}`);
  const response = await apiRequest(`/api/emails/${encodeURIComponent(address)}/webhook/test`, { method: "POST" });
  const data = await response.json();
  if (!response.ok || !data.success) {
    spinner.stop("Failed");
    fail(data.error || data.message || "Webhook test failed", { hint: data.hint || "Check the endpoint and sender authentication, then retry.", status: response.status, json: options.json, fields: options.fields });
  }
  spinner.stop(`${S.success} Test delivered`);
  if (options.json) return jsonOut(data, options.fields);
  heading(`Mailbox ${address}`);
  row("Delivery", pc.green("successful"));
  if (typeof data.status === "number") row("Endpoint", `HTTP ${data.status}`);
  blank();
}

// ── Set forward ─────────────────────────────────

async function forwardCli(options: EmailOptions): Promise<void> {
  const domain = await requireDomain(options);
  if (!options.slug) {
    fail("Slug required", { hint: "Usage: domani email forward hello@example.com --forward-to me@gmail.com", code: "validation_error", json: options.json, fields: options.fields });
  }
  if (options.dryRun) {
    return dryRunOut("email_forward", {
      address: `${options.slug}@${domain}`,
      forward_to: options.forwardTo || null,
    }, options.json, options.fields);
  }

  const s = createSpinner(!options.json);
  const forwardTo = options.forwardTo || null;
  s.start(`Updating forward for ${options.slug}@${domain}`);

  const fwdAddress = encodeURIComponent(`${options.slug}@${domain}`);
  const res = await apiRequest(
    `/api/emails/${fwdAddress}`,
    { method: "PATCH", body: JSON.stringify({ forward_to: forwardTo }) },
  );
  const data = await res.json();

  if (!res.ok) {
    s.stop("Failed");
    fail(data.error || data.message, { hint: data.hint, status: res.status, json: options.json, fields: options.fields });
  }

  s.stop(`${S.success} Forward ${forwardTo ? "set" : "removed"}`);

  if (options.json) {
    jsonOut(data, options.fields);
    return;
  }

  heading(`Mailbox ${data.address}`);
  row("Forward to", data.forward_to ? pc.cyan(data.forward_to) : pc.dim("none"));
  blank();
}

// ── Health check (legacy) ────────────────────────

async function checkEmailHealth(domain: string, json: boolean, fields?: string): Promise<void> {
  const s = createSpinner(!json);
  s.start(`Checking email health for ${fmt.domain(domain)}`);

  const res = await apiRequest(
    `/api/domains/${encodeURIComponent(domain)}/email/check`
  );
  const data = await res.json();

  if (!res.ok) {
    s.stop("Failed");
    fail(data.error || data.message, { hint: data.hint, status: res.status, json, fields });
  }

  s.stop("Email health checked");

  if (json) {
    jsonOut(data, fields);
    return;
  }

  heading(`Email Health ${fmt.domain(data.domain)}`);

  if (data.provider) {
    row("Provider", pc.cyan(providerLabel(data.provider)));
  } else {
    row("Provider", pc.dim("unknown"));
  }

  if (data.mx.configured) {
    row(
      "MX",
      `${S.success} ${pc.green("propagated")} ${pc.dim(`(${data.mx.records.length} record${data.mx.records.length !== 1 ? "s" : ""})`)}`
    );
  } else {
    row("MX", `${S.error} ${pc.red("not configured")}`);
  }

  if (data.spf.configured) {
    row("SPF", `${S.success} ${pc.green(data.spf.value)}`);
  } else {
    row("SPF", `${S.error} ${pc.red("missing")}`);
  }

  if (data.dmarc.configured) {
    const val =
      data.dmarc.value.length > 50
        ? data.dmarc.value.slice(0, 50) + "..."
        : data.dmarc.value;
    row("DMARC", `${S.success} ${pc.green(val)}`);
  } else {
    row("DMARC", `${S.error} ${pc.red("missing")}`);
  }

  if (data.dkim.configured) {
    row(
      "DKIM",
      `${S.success} ${pc.green("found")} ${pc.dim(`(${data.dkim.selectors.join(", ")})`)}`
    );
  } else {
    row("DKIM", `${S.warning} ${pc.yellow("not found")}`);
  }

  blank();

  if (!data.mx.configured) {
    hintCommand("Set up email:", `domani email ${domain} google`);
    blank();
  } else if (!data.spf.configured || !data.dmarc.configured) {
    hint(
      "SPF and DMARC protect against email spoofing. Re-run email setup to add them."
    );
    blank();
  }
}

// ── Provider connect (legacy) ────────────────────

async function connectProvider(domain: string, provider: string | undefined, json: boolean, fields?: string): Promise<void> {
  if (provider) {
    return setupProviderDns(domain, provider, json, fields);
  }
  return interactiveProvider(domain, json, fields);
}

async function interactiveProvider(domain: string, json: boolean, fields?: string): Promise<void> {
  const s = createSpinner(!json);
  s.start("Loading email providers");

  const res = await apiRequest(
    `/api/domains/${encodeURIComponent(domain)}/connect`
  );
  const data = await res.json();

  if (!res.ok) {
    s.stop("Failed");
    fail(data.error || data.message, { hint: data.hint, status: res.status, json, fields });
  }

  s.stop("Providers loaded");

  const providers = data.providers?.email || [];
  if (providers.length === 0) {
    fail("No email providers available", { code: "not_found", json, fields });
  }

  const selected = await select({
    message: "Choose an email provider",
    options: providers.map((p: { name: string }) => ({
      value: p.name,
      label: providerLabel(p.name),
    })),
  });

  if (isCancel(selected)) {
    process.exit(0);
  }

  return setupProviderDns(domain, selected as string, json, fields);
}

async function setupProviderDns(
  domain: string,
  provider: string,
  json: boolean,
  fields?: string
): Promise<void> {
  if (json) {
    const res = await apiRequest(
      `/api/domains/${encodeURIComponent(domain)}/connect`,
      { method: "POST", body: JSON.stringify({ target: provider }) }
    );
    const data = await res.json();
    if (!res.ok) {
      fail(data.error || data.message, { hint: data.hint, status: res.status, json, fields });
    }
    jsonOut(data, fields);
    return;
  }

  const previewRes = await apiRequest(
    `/api/domains/${encodeURIComponent(domain)}/connect?provider=${encodeURIComponent(provider)}`
  );
  if (!previewRes.ok) {
    const data = await previewRes.json();
    fail(data.error || data.message, { hint: data.hint, status: previewRes.status, json, fields });
  }
  const previewData = await previewRes.json();
  const records: DnsRecord[] = previewData.preview?.records ?? [];
  const resolvedProvider = previewData.preview?.provider ?? provider;
  const label = providerLabel(resolvedProvider);

  heading(`Email ${fmt.domain(domain)}`);
  row("Provider", pc.cyan(label));

  if (records.length) {
    blank();
    console.log(`  ${pc.bold("DNS Records")}`);

    const colWidths = [8, 24, 40];
    const pt = createProgressTable(
      ["Type", "Name", "Value"],
      records.map((r) => ({ cells: recordCells(r), status: "pending" as const })),
      colWidths
    );
    pt.start();

    const res = await apiRequest(
      `/api/domains/${encodeURIComponent(domain)}/connect`,
      { method: "POST", body: JSON.stringify({ target: provider }) }
    );
    const data = await res.json();

    if (!res.ok) {
      pt.stop();
      blank();
      fail(data.error || data.message, { hint: data.hint, status: res.status, json, fields });
    }

    const resultRecords = data.records || [];
    for (let i = 0; i < records.length; i++) {
      const match = resultRecords.find(
        (rr: { record: DnsRecord; status: string }) =>
          rr.record.type === records[i].type &&
          rr.record.name === records[i].name &&
          rr.record.value === records[i].value
      );
      if (match?.status === "already_set") {
        pt.markDone(i);
      } else {
        await sleep(60);
        pt.markDone(i);
      }
    }
    await sleep(80);
    pt.stop();

    const created = resultRecords.filter((r: { status: string }) => r.status === "created" || r.status === "updated").length;
    const alreadySet = resultRecords.filter((r: { status: string }) => r.status === "already_set").length;
    let summary: string;
    if (alreadySet === resultRecords.length) {
      summary = `All ${alreadySet} records already set`;
    } else if (alreadySet > 0) {
      summary = `${created} created, ${alreadySet} already set`;
    } else {
      summary = `${created} DNS records set`;
    }

    blank();
    console.log(`  ${S.success} ${pc.green(`Email configured - ${summary}`)}`);
  } else {
    const s = createSpinner(true);
    s.start("Setting DNS records");

    const res = await apiRequest(
      `/api/domains/${encodeURIComponent(domain)}/connect`,
      { method: "POST", body: JSON.stringify({ target: provider }) }
    );
    const data = await res.json();

    if (!res.ok) {
      s.stop("Failed");
      fail(data.error || data.message, { hint: data.hint, status: res.status, json, fields });
    }

    s.stop(`${S.success} Email configured via ${pc.cyan(label)}`);
  }

  blank();
  hintCommand("Verify propagation:", `domani email ${domain} --check`);
  blank();
}
