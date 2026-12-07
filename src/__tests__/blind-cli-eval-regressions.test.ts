import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { execFile, execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const cliRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cliBin = path.join(cliRoot, "dist/domani.cjs");

function runCli(args: string[], extraEnv: Record<string, string> = {}): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      [cliBin, ...args],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          CI: "true",
          NO_COLOR: "1",
          DOMANI_API_KEY: "domani_sk_testfixture1234567890",
          ...extraEnv,
        },
        timeout: 10_000,
      },
      (err, stdout, stderr) => {
        const status = err && typeof (err as { code?: unknown }).code === "number" ? ((err as { code: number }).code) : err ? 1 : 0;
        resolve({ status, stdout: stdout ?? "", stderr: stderr ?? "" });
      },
    );
    child.stdin?.end();
  });
}

test("build CLI bundle before regression assertions", () => {
  execFileSync(process.execPath, [path.join(cliRoot, "build.mjs")], { cwd: cliRoot, stdio: "pipe" });
});

test("spend and destructive commands fail closed in non-TTY without --yes and fire zero mutations", async () => {
  const mutations: string[] = [];
  const server = http.createServer((req, res) => {
    if (req.method !== "GET") {
      mutations.push(`${req.method} ${req.url}`);
    }
    res.setHeader("Content-Type", "application/json");
    if (req.url?.startsWith("/api/domains/search")) {
      res.end(JSON.stringify({ domain: "mocktest.dev", available: true, price: 12, currency: "USD" }));
      return;
    }
    if (req.url === "/api/domains/mocktest.dev") {
      res.end(JSON.stringify({ domain: "mocktest.dev", renewal_price: 12.99, min_renewal_years: 1 }));
      return;
    }
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as { port: number };
  const apiUrl = `http://127.0.0.1:${port}`;

  try {
    const cases = [
      ["--api-url", apiUrl, "buy", "mocktest.dev", "--json"],
      ["--api-url", apiUrl, "renew", "mocktest.dev", "--json"],
      ["--api-url", apiUrl, "provision", "mocktest.dev", "--json"],
      ["--api-url", apiUrl, "cancel", "--json"],
      ["--api-url", apiUrl, "card", "remove", "--json"],
      ["--api-url", apiUrl, "dns", "mocktest.dev", "delete", "--type", "A", "--name", "@", "--json"],
      ["--api-url", apiUrl, "email", "delete", "--domain", "mocktest.dev", "--slug", "hi", "--json"],
    ];

    for (const args of cases) {
      const res = await runCli(args);
      assert.equal(res.status, 1, `expected exit 1 for ${args.join(" ")}, got ${res.status}: ${res.stdout} ${res.stderr}`);
      const parsed = JSON.parse(res.stdout);
      assert.equal(parsed.code, "confirmation_required", `expected confirmation_required for ${args.join(" ")}`);
      assert.match(parsed.hint, /--yes/);
    }
    assert.deepEqual(mutations, [], `no mutations should fire without --yes; got ${mutations.join(", ")}`);

    // buy with --max-price below quote fails fast locally without calling POST /api/domains/buy
    const lowMax = await runCli(["--api-url", apiUrl, "buy", "mocktest.dev", "--max-price", "5", "--yes", "--json"]);
    assert.equal(lowMax.status, 1);
    const lowBody = JSON.parse(lowMax.stdout);
    assert.equal(lowBody.code, "price_above_max");
    assert.deepEqual(mutations, [], "buy above --max-price must abort before POST /api/domains/buy");
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("domani token masks secret by default in JSON and non-TTY modes and only reveals with --reveal", async () => {
  const masked = await runCli(["token", "--json"]);
  assert.equal(masked.status, 0);
  const maskedJson = JSON.parse(masked.stdout);
  assert.equal(maskedJson.masked, true);
  assert.ok(!maskedJson.token.includes("testfixture1234567890"), "must not leak raw token without --reveal");

  const revealed = await runCli(["token", "--json", "--reveal"]);
  assert.equal(revealed.status, 0);
  const revealedJson = JSON.parse(revealed.stdout);
  assert.equal(revealedJson.masked, false);
  assert.equal(revealedJson.token, "domani_sk_testfixture1234567890");
});

test("--api-url rejects plaintext remote HTTP, file://, and invalid URLs without raw stack traces", async () => {
  for (const badUrl of ["http://example.invalid", "file:///etc/passwd", "not-a-url", "https://domani.run/?foo=bar"]) {
    const res = await runCli(["--api-url", badUrl, "me", "--json"]);
    assert.equal(res.status, 1, `expected exit 1 for ${badUrl}`);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.code, "validation_error", badUrl);
    assert.ok(!res.stderr.includes("TypeError: fetch failed"), `raw stack trace leaked for ${badUrl}`);
  }
});

test("Commander parse errors emit structured JSON in --json / non-TTY mode", async () => {
  for (const args of [["whois", "--json"], ["search", "example.com", "--evil-flag", "--json"], ["__unknown_subcmd__", "--json"]]) {
    const res = await runCli(args);
    assert.equal(res.status, 1, args.join(" "));
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.code, "cli_usage_error", args.join(" "));
    assert.ok(parsed.error);
    assert.ok(parsed.hint);
  }
});

test("search --fields projects array items and missing-domain hints match the command name", async () => {
  const server = http.createServer((_req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ domain: "example.com", available: false, price: 10.88, currency: "USD" }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as { port: number };
  try {
    const searchRes = await runCli(["--api-url", `http://127.0.0.1:${port}`, "search", "example.com", "--json", "--fields", "domain,available"]);
    assert.equal(searchRes.status, 0);
    const parsed = JSON.parse(searchRes.stdout);
    assert.ok(Array.isArray(parsed.results), `expected results[] array, got ${searchRes.stdout}`);
    assert.deepEqual(parsed.results, [{ domain: "example.com", available: false }]);

    const dnsMissing = await runCli(["dns"]);
    assert.equal(dnsMissing.status, 1);
    assert.match(JSON.parse(dnsMissing.stdout).hint, /domani dns example\.com/);

    const connectMissing = await runCli(["connect"]);
    assert.equal(connectMissing.status, 1);
    assert.match(JSON.parse(connectMissing.stdout).hint, /domani connect example\.com/);

    const badWebhookDry = await runCli(["webhooks", "create", "--url", "file:///etc/passwd", "--events", "domain.purchased", "--dry-run", "--json"]);
    assert.equal(badWebhookDry.status, 1);
    assert.equal(JSON.parse(badWebhookDry.stdout).code, "validation_error");

    const loopbackWebhookDry = await runCli(["webhooks", "create", "--url", "https://127.0.0.1/hook", "--events", "domain.purchased", "--dry-run", "--json"]);
    assert.equal(loopbackWebhookDry.status, 1);
    assert.equal(JSON.parse(loopbackWebhookDry.stdout).code, "validation_error");
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("403 INSUFFICIENT_SCOPE returns insufficient_scope code and scoped login fix_command", async () => {
  const server = http.createServer((_req, res) => {
    res.statusCode = 403;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({
      error: "This token lacks the 'tokens:read' scope",
      code: "INSUFFICIENT_SCOPE",
      required_scope: "tokens:read",
      hint: "This token needs the 'tokens:read' scope. Request a delegated grant via POST /api/auth/cli with scopes including 'tokens:read'.",
    }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as { port: number };
  try {
    const res = await runCli(["--api-url", `http://127.0.0.1:${port}`, "tokens", "list", "--json"]);
    assert.equal(res.status, 1);
    const body = JSON.parse(res.stdout);
    assert.equal(body.code, "insufficient_scope");
    assert.equal(body.required_scope, "tokens:read");
    assert.equal(body.fix_command, "domani login --scopes tokens:read");
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
