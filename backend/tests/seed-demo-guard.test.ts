import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Guards of the demo seed (`scripts/seed-demo-data.mjs`). It lives at the
 * repository root, not in a workspace, so these tests sit in the backend
 * workspace only because it is the one with a test runner suited to
 * spawning real child processes (vitest). No database is contacted: every
 * case is refused before a client is created, and the URL points at an
 * unreachable host/port so a guard regression cannot quietly connect.
 *
 * The guard protects a full wipe of 11 application tables, so the
 * assertions check the specific refusal message, not just the exit code:
 * a connection error must never be able to masquerade as a refusal.
 */

const SCRIPT_PATH = fileURLToPath(
  new URL("../../scripts/seed-demo-data.mjs", import.meta.url),
);

const UNREACHABLE_URL = "postgres://seed:secret@127.0.0.1:59999";

/**
 * Child environment built explicitly: never inherit DATABASE_URL,
 * SUMMARLY_SEED_CONFIRM, or libpq PG* fallbacks from the parent, so a
 * developer's real `.env`/shell cannot weaken a negative case.
 */
function childEnv(overrides: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (key === "DATABASE_URL" || key === "SUMMARLY_SEED_CONFIRM") continue;
    if (key.startsWith("PG")) continue;
    env[key] = value;
  }
  return { ...env, ...overrides };
}

function runSeed(env: NodeJS.ProcessEnv) {
  const result = spawnSync(process.execPath, [SCRIPT_PATH], {
    env,
    encoding: "utf8",
    timeout: 20_000,
  });
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  expect(result.error).toBeUndefined();
  return { status: result.status, stdout, stderr };
}

/** A connection attempt would prove the guard let the script through. */
function expectNoConnectionAttempt(stdout: string, stderr: string) {
  const output = `${stdout}\n${stderr}`;
  expect(output).not.toMatch(
    /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|getaddrinfo|password authentication|connection terminated/i,
  );
}

describe("demo seed destructive-path guards", () => {
  it("refuses to run without DATABASE_URL", () => {
    const { status, stdout, stderr } = runSeed(childEnv({}));

    expect(status).toBe(1);
    expect(stderr).toContain("DATABASE_URL is required");
    expect(stderr).toContain('name must end in "_demo"');
    expectNoConnectionAttempt(stdout, stderr);
  });

  it('refuses a name that contains "demo" but does not end in "_demo"', () => {
    const { status, stdout, stderr } = runSeed(
      childEnv({
        DATABASE_URL: `${UNREACHABLE_URL}/summarly_demo_scratch`,
        SUMMARLY_SEED_CONFIRM: "yes",
      }),
    );

    expect(status).toBe(1);
    expect(stderr).toContain(
      'Refusing to seed database "summarly_demo_scratch"',
    );
    expect(stderr).toContain('must END in "_demo"');
    expectNoConnectionAttempt(stdout, stderr);
  });

  it('refuses a "_demo" database without SUMMARLY_SEED_CONFIRM', () => {
    const { status, stdout, stderr } = runSeed(
      childEnv({ DATABASE_URL: `${UNREACHABLE_URL}/summarly_demo` }),
    );

    expect(status).toBe(1);
    expect(stderr).toContain(
      "Refusing to seed without explicit confirmation.",
    );
    expect(stderr).toContain("Target database: 127.0.0.1:59999/summarly_demo");
    expect(stderr).toContain("No changes were made.");
    expectNoConnectionAttempt(stdout, stderr);
  });

  it("does not let the confirmation override the name rule", () => {
    const { status, stdout, stderr } = runSeed(
      childEnv({
        DATABASE_URL: `${UNREACHABLE_URL}/summarly`,
        SUMMARLY_SEED_CONFIRM: "yes",
      }),
    );

    expect(status).toBe(1);
    expect(stderr).toContain('Refusing to seed database "summarly"');
    expect(stderr).toContain('must END in "_demo"');
    // Refused before the destructive warning is ever printed.
    expect(stderr).not.toContain("WARNING");
    expectNoConnectionAttempt(stdout, stderr);
  });
});
