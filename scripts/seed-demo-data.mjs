#!/usr/bin/env node
/**
 * Fake-data seed for README screenshots (DEVELOPMENT UTILITY ONLY).
 *
 * This script never touches application behaviour: it only writes rows
 * into a DISPOSABLE demo database so the dashboard can be photographed
 * with realistic groups, messages, runs, and summaries.
 *
 * ---------------------------------------------------------------------
 * SAFETY (hard requirement)
 * ---------------------------------------------------------------------
 * - DATABASE_URL must be set in the environment (the script does NOT
 *   load the repository .env, so it can never silently pick up the real
 *   `summarly` database).
 * - The database name must END in "_demo" (case-insensitive, e.g.
 *   `summarly_demo`). A name that merely contains "demo" — such as
 *   `summarly_demo_scratch` — is refused with exit code 1.
 * - SUMMARLY_SEED_CONFIRM must be exactly "yes". Without it the script
 *   prints the resolved target and the tables it will empty, then exits
 *   1 WITHOUT connecting. This mirrors the backend test-database guard.
 *   The suffix rule alone is not enough: a database named `summarly_demo`
 *   can still contain messages someone cares about, so the confirmation is
 *   the second, independent gate.
 * - After connecting, `current_database()` is checked again against the
 *   same name rule, so a mismatched URL/driver setting cannot bypass the
 *   guard.
 * - Nothing is dropped, but this IS a full wipe: inside one transaction
 *   the script DELETEs every row of the application tables, inserts
 *   fresh demo data, and COMMITs. That is safe only because the database
 *   is disposable and both guards above passed.
 * - It never runs `docker compose down -v`, never resets volumes, and
 *   never touches the developer's `summarly` database.
 *
 * ---------------------------------------------------------------------
 * DEMO LOGIN (intentionally public — demo database only)
 * ---------------------------------------------------------------------
 *   password: demo-summarly-2026
 *
 * The password is documented here on purpose: this account exists only
 * in the throwaway demo database created for screenshots. Never reuse
 * this password (or this seed) against a real installation.
 *
 * ---------------------------------------------------------------------
 * Usage
 * ---------------------------------------------------------------------
 *   1. Create a demo database and migrate it, e.g.:
 *        CREATE DATABASE summarly_demo;
 *        DATABASE_URL=postgres://…/summarly_demo \
 *          npm run migrate -w @summarly/backend up
 *   2. Seed it (idempotent; safe to run repeatedly, but destructive:
 *      it empties the application tables of the demo database):
 *        DATABASE_URL=postgres://…/summarly_demo \
 *          SUMMARLY_SEED_CONFIRM=yes npm run seed:demo
 *
 * Provider/model: the summary-worker's deterministic mock adapter
 * (`MOCK_PROVIDER_NAME` = "mock", `MOCK_MODEL_NAME` = "mock-1"), so the
 * seeded summaries match what the app itself would persist.
 *
 * All names, phone numbers, JIDs, messages, and URLs are invented.
 */

import { randomBytes, scryptSync } from "node:crypto";
import pg from "pg";

const { Client } = pg;

const DEMO_PASSWORD = "demo-summarly-2026";
const DEMO_TIMEZONE = "America/Caracas";
const DEMO_DATE_FORMAT = "DD/MM/YYYY";
const MOCK_PROVIDER = "mock";
const MOCK_MODEL = "mock-1";

/** Fixed UUIDs keep demo URLs stable across re-seeds (nice for screenshots). */
const IDS = {
  connection: "0b000000-0000-4000-8000-000000000001",
  providerConfig: "0b000000-0000-4000-8000-000000000002",
  adminCredentials: "0b000000-0000-4000-8000-000000000003",
  groups: {
    acme: "0a000000-0000-4000-8000-000000000001",
    soporte: "0a000000-0000-4000-8000-000000000002",
    ventas: "0a000000-0000-4000-8000-000000000003",
  },
  runs: {
    acmeYesterday: "0c000000-0000-4000-8000-000000000001",
    soporteDayBefore: "0c000000-0000-4000-8000-000000000002",
    acmeFailedToday: "0c000000-0000-4000-8000-000000000003",
  },
  summaries: {
    acme: "0d000000-0000-4000-8000-000000000001",
    soporte: "0d000000-0000-4000-8000-000000000002",
  },
};

function fail(message) {
  console.error(`[seed-demo] ERROR: ${message}`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Target database guard
// ---------------------------------------------------------------------------

/** Explicit acknowledgement; mirrors backend/scripts/test-db-guard.ts. */
const SEED_CONFIRM_VAR = "SUMMARLY_SEED_CONFIRM";

/** Only names ending in `_demo` are disposable demo databases. */
const DEMO_DB_NAME_PATTERN = /_demo$/i;

/**
 * Application tables this script empties, in FK-safe order. Shared by the
 * confirmation warning and the DELETE loop so the two can never drift.
 */
const EMPTIED_TABLES = [
  "summaries",
  "summary_runs",
  "messages",
  "group_members",
  "contact_overrides",
  "groups",
  "whatsapp_connections",
  "ai_provider_configs",
  "admin_credentials",
  "admin_sessions",
  "app_settings",
];

function readTarget() {
  const raw = process.env.DATABASE_URL?.trim();
  if (raw === undefined || raw === "") {
    fail(
      "DATABASE_URL is required. Point it at a disposable demo database " +
        '(its name must end in "_demo"), e.g. ' +
        "postgres://summarly:…@127.0.0.1:5432/summarly_demo",
    );
  }

  let url;
  try {
    url = new URL(raw);
  } catch {
    fail("DATABASE_URL is not a valid URL.");
  }

  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    fail(`DATABASE_URL must be a postgres:// URL (got "${url.protocol}").`);
  }

  const databaseName = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
  if (databaseName === "") {
    fail("DATABASE_URL does not name a database.");
  }
  if (!DEMO_DB_NAME_PATTERN.test(databaseName)) {
    fail(
      `Refusing to seed database "${databaseName}": the database name must ` +
        'END in "_demo" (for example summarly_demo). This script EMPTIES ' +
        "every row of the application tables, so it only ever runs against " +
        "a disposable demo database — never the real one, and never a " +
        'scratch database that merely contains "demo".',
    );
  }

  // Host/port/database only: never echo credentials.
  const safeTarget = `${url.hostname}:${url.port || "5432"}/${databaseName}`;
  return { connectionString: raw, databaseName, safeTarget };
}

/**
 * Refuses to continue unless the operator acknowledged the wipe. Called
 * after the name rule and BEFORE any client is created or connected.
 */
function requireConfirmation(target) {
  if (process.env[SEED_CONFIRM_VAR] === "yes") {
    // Loud, unconditional warning (same tone as the backend test-db guard):
    // this script really does empty every application table.
    process.stderr.write(
      `[seed-demo] WARNING: ${SEED_CONFIRM_VAR}=yes — the seed will EMPTY every row of ` +
        `${EMPTIED_TABLES.length} application tables in "${target.safeTarget}". ` +
        "That is destructive and only acceptable because the database is disposable.\n",
    );
    return;
  }

  console.error(
    [
      "[seed-demo] Refusing to seed without explicit confirmation.",
      "",
      `  Target database: ${target.safeTarget}`,
      `  This script DELETES every row from these ${EMPTIED_TABLES.length} tables:`,
      ...EMPTIED_TABLES.map((table) => `    - ${table}`),
      "",
      "  This is DESTRUCTIVE and irreversible for any data you care about.",
      "  It is only meant for a DISPOSABLE demo database whose name ends in",
      '  "_demo" and whose contents can be thrown away at any time.',
      "",
      "  If — and only if — the target above is that throwaway database, re-run",
      `  with ${SEED_CONFIRM_VAR}=yes in the environment.`,
      "",
      "  No changes were made.",
    ].join("\n"),
  );
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Time-zone helpers (no dependencies; Node's Intl is enough)
// ---------------------------------------------------------------------------

function zoneOffsetMs(timeZone, date) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = Object.fromEntries(
    formatter
      .formatToParts(date)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value]),
  );
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  const truncatedMs = Math.floor(date.getTime() / 1000) * 1000;
  return asUtc - truncatedMs;
}

/** UTC instant of a wall-clock time in `timeZone` (handles fixed offsets). */
function zonedDateTimeToUtc(timeZone, year, month, day, hour = 0, minute = 0) {
  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const firstOffset = zoneOffsetMs(timeZone, new Date(utcGuess));
  let utc = utcGuess - firstOffset;
  const secondOffset = zoneOffsetMs(timeZone, new Date(utc));
  if (secondOffset !== firstOffset) utc = utcGuess - secondOffset;
  return new Date(utc);
}

function localParts(timeZone, date) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  const parts = Object.fromEntries(
    formatter
      .formatToParts(date)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value]),
  );
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
  };
}

function shiftLocalDate(parts, days) {
  const shifted = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  };
}

function formatIsoDate(parts) {
  return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

const SPANISH_MONTHS = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
];

// ---------------------------------------------------------------------------
// Demo data definitions (all invented)
// ---------------------------------------------------------------------------

const PEOPLE = {
  carlos: { name: "Carlos Demo", jid: "100000000000001@lid", phone: null },
  ana: {
    name: "Ana Demo",
    jid: "100000000000002@lid",
    phone: "100000000000002@s.whatsapp.net",
  },
  luis: {
    name: "Luis Demo",
    jid: "100000000000003@lid",
    phone: "100000000000003@s.whatsapp.net",
  },
  maria: { name: "María Demo", jid: "100000000000004@lid", phone: null },
  diego: { name: "Diego Demo", jid: "100000000000005@lid", phone: null },
  elena: { name: "Elena Demo", jid: "100000000000006@lid", phone: null },
  pedro: { name: "Pedro Demo", jid: "100000000000007@lid", phone: null },
  sofia: { name: "Sofía Demo", jid: "100000000000008@lid", phone: null },
  javier: { name: "Javier Demo", jid: "100000000000009@lid", phone: null },
  valeria: { name: "Valeria Demo", jid: "100000000000010@lid", phone: null },
};

const GROUPS = [
  {
    key: "acme",
    id: IDS.groups.acme,
    name: "Acme Launch",
    chatId: "120363000000000001@g.us",
    monitored: true,
  },
  {
    key: "soporte",
    id: IDS.groups.soporte,
    name: "Soporte Interno",
    chatId: "120363000000000002@g.us",
    monitored: true,
  },
  {
    key: "ventas",
    id: IDS.groups.ventas,
    name: "Equipo Ventas",
    chatId: "120363000000000003@g.us",
    monitored: false,
  },
];

/**
 * [personKey, isAdmin, active] per MONITORED group only. Rosters are
 * monitored-group-only (migration 0006): `Equipo Ventas` is unmonitored, so
 * it deliberately gets no group_members rows. One member has left each
 * monitored group (active = false), for 12 rows in total.
 */
const MEMBERS = {
  acme: [
    ["carlos", true, true],
    ["ana", true, true],
    ["luis", false, true],
    ["maria", false, true],
    ["diego", false, false],
    ["elena", false, true],
  ],
  soporte: [
    ["carlos", true, true],
    ["pedro", true, true],
    ["sofia", false, true],
    ["javier", false, true],
    ["valeria", false, false],
    ["ana", false, true],
  ],
};

const now = new Date();
const todayLocal = localParts(DEMO_TIMEZONE, now);
const todayStart = zonedDateTimeToUtc(
  DEMO_TIMEZONE,
  todayLocal.year,
  todayLocal.month,
  todayLocal.day,
  0,
  0,
);
const elapsedTodayMs = Math.max(now.getTime() - todayStart.getTime(), 60_000);

/**
 * Pull synthetic timestamps back so they are not deliberately in the
 * future: cap at 1 s before the clock, which absorbs clock skew between
 * Node and PostgreSQL. The `elapsedTodayMs` floor above (60 s) would
 * otherwise push "today" samples and run stamps up to ~57 s past the real
 * clock when the script runs just after local midnight. Sole exception is
 * the failed run's `end_at` floor (see below), which can sit at most 1 s
 * ahead of the clock right after local midnight because the schema CHECK
 * requires `end_at > start_at`.
 */
function notFuture(date) {
  return new Date(Math.min(date.getTime(), Date.now() - 1000));
}

/** Local midnight of `offset` days from today (0 = today). */
function dayStart(offset) {
  const parts = shiftLocalDate(todayLocal, offset);
  return zonedDateTimeToUtc(
    DEMO_TIMEZONE,
    parts.year,
    parts.month,
    parts.day,
    0,
    0,
  );
}

/** A wall-clock time on a previous/next local day. */
function dayAt(offset, hour, minute) {
  const parts = shiftLocalDate(todayLocal, offset);
  return zonedDateTimeToUtc(
    DEMO_TIMEZONE,
    parts.year,
    parts.month,
    parts.day,
    hour,
    minute,
  );
}

/** A time TODAY, spread between local midnight and the moment of seeding. */
function todayAt(fraction) {
  return new Date(
    todayStart.getTime() + Math.floor(elapsedTodayMs * fraction),
  );
}

const launchLocal = shiftLocalDate(todayLocal, 18);
const LAUNCH_DATE_LABEL = `${launchLocal.day} de ${SPANISH_MONTHS[launchLocal.month - 1]}`;
const DUE_DATE = formatIsoDate(shiftLocalDate(todayLocal, 8));

/**
 * [key, groupKey, personKey, sentAt, body, messageType?]
 * Timestamps are relative to the moment this script runs, so screenshots
 * stay current. Carlos is the linked account (from_me = true).
 */
const MESSAGE_DEFS = [
  // ---- Acme Launch — two days ago ----
  ["a-d2-1", "acme", "ana", dayAt(-2, 9, 10), "Buenos días, equipo. Ya está listo el borrador del plan de lanzamiento."],
  ["a-d2-2", "acme", "carlos", dayAt(-2, 9, 40), `Gracias Ana. Revisé el plan y la fecha de lanzamiento tentativa sigue siendo el ${LAUNCH_DATE_LABEL}. We should lock the launch date soon.`],
  ["a-d2-3", "acme", "luis", dayAt(-2, 10, 5), "I'll update the landing page copy today."],
  ["a-d2-4", "acme", "maria", dayAt(-2, 11, 20), "¿Confirmamos el presupuesto de marketing para la campaña?"],
  ["a-d2-5", "acme", "carlos", dayAt(-2, 12, 0), "Sí, confirmado: mantenemos el presupuesto aprobado para diciembre."],
  ["a-d2-6", "acme", "diego", dayAt(-2, 14, 15), "Here is the invoice template we will use for the first clients: https://example.com/acme/invoice-template", "link"],
  ["a-d2-7", "acme", "elena", dayAt(-2, 16, 30), "Propongo una reunión de seguimiento el viernes a las 10:00."],
  ["a-d2-8", "acme", "ana", dayAt(-2, 17, 45), "Perfecto, lo agendo y comparto la invitación."],

  // ---- Acme Launch — yesterday ----
  ["a-d1-1", "acme", "carlos", dayAt(-1, 8, 30), "Buen día. Necesitamos cerrar la fecha de lanzamiento hoy. We must lock the launch date today; after that we can close the vendor invoice."],
  ["a-d1-2", "acme", "ana", dayAt(-1, 9, 0), `De acuerdo. La fecha de lanzamiento queda confirmada para el ${LAUNCH_DATE_LABEL}.`],
  ["a-d1-3", "acme", "luis", dayAt(-1, 9, 25), "The final invoice for the vendor is in the shared drive."],
  ["a-d1-4", "acme", "maria", dayAt(-1, 10, 10), "¿Alguien revisó los precios de la página nueva?"],
  ["a-d1-5", "acme", "carlos", dayAt(-1, 10, 45), "Sí, ya revisé los precios. Falta la factura del proveedor para cerrar el mes. The invoice must match the purchase order."],
  ["a-d1-6", "acme", "elena", dayAt(-1, 11, 30), "I suggest we run a small beta with five clients before launch."],
  ["a-d1-7", "acme", "ana", dayAt(-1, 12, 15), "Me parece bien. ¿Quién se encarga de la lista de clientes beta?"],
  ["a-d1-8", "acme", "diego", dayAt(-1, 13, 5), `Yo puedo preparar la lista. Owner: Diego Demo due ${DUE_DATE}`],
  ["a-d1-9", "acme", "carlos", dayAt(-1, 14, 0), "Gracias Diego. También necesitamos la factura final antes del viernes."],
  ["a-d1-10", "acme", "luis", dayAt(-1, 15, 10), "I'll send the updated invoice by Thursday."],
  ["a-d1-11", "acme", "maria", dayAt(-1, 16, 0), "¿Publicamos el anuncio en LinkedIn la semana del lanzamiento?"],
  ["a-d1-12", "acme", "ana", dayAt(-1, 16, 40), "Sí, vamos con eso. Confirmado."],
  ["a-d1-13", "acme", "elena", dayAt(-1, 17, 5), "Aquí está el calendario de contenidos: https://example.com/acme/content-calendar", "link"],
  ["a-d1-14", "acme", "carlos", dayAt(-1, 17, 50), "Excelente. Mañana revisamos el estado final de la campaña."],

  // ---- Acme Launch — today ----
  ["a-t-1", "acme", "carlos", todayAt(0.12), "Buenos días. ¿Cómo va todo para el lanzamiento?"],
  ["a-t-2", "acme", "ana", todayAt(0.26), "Todo en orden. La fecha de lanzamiento se mantiene."],
  ["a-t-3", "acme", "luis", todayAt(0.4), "The invoice was sent to the client this morning."],
  ["a-t-4", "acme", "maria", todayAt(0.54), "Recibí la factura, gracias. Falta confirmar el pago."],
  ["a-t-5", "acme", "carlos", todayAt(0.66), "Perfecto, hago seguimiento del pago y de la factura hoy. I'll confirm the invoice status this afternoon."],
  ["a-t-6", "acme", "elena", todayAt(0.78), "I shared the final checklist: https://example.com/acme/launch-checklist", "link"],
  ["a-t-7", "acme", "ana", todayAt(0.88), "¿Revisamos el checklist en la reunión de las 4?"],
  ["a-t-8", "acme", "carlos", todayAt(0.96), "Sí, nos vemos a las 4."],

  // ---- Soporte Interno — two days ago ----
  ["s-d2-1", "soporte", "pedro", dayAt(-2, 8, 45), "Buenos días. Ayer tuvimos dos tickets por el acceso al panel."],
  ["s-d2-2", "soporte", "sofia", dayAt(-2, 9, 15), "Sí, ya restablecí las contraseñas de ambos usuarios."],
  ["s-d2-3", "soporte", "javier", dayAt(-2, 9, 50), "The VPN is dropping every few hours for the support team."],
  ["s-d2-4", "soporte", "sofia", dayAt(-2, 10, 30), "¿Podemos revisar el proveedor de VPN esta semana?"],
  ["s-d2-5", "soporte", "pedro", dayAt(-2, 11, 10), "Sí, lo revisamos. Necesitamos una propuesta antes del viernes."],
  ["s-d2-6", "soporte", "javier", dayAt(-2, 12, 0), "I'll document the current VPN setup and share it."],
  ["s-d2-7", "soporte", "ana", dayAt(-2, 13, 20), "Gracias Javier. ¿Afecta esto a los clientes?"],
  ["s-d2-8", "soporte", "pedro", dayAt(-2, 14, 5), "No, por ahora solo al equipo interno."],
  ["s-d2-9", "soporte", "sofia", dayAt(-2, 15, 15), "Encontré esta guía de diagnóstico: https://example.com/support/vpn-diagnostics", "link"],
  ["s-d2-10", "soporte", "carlos", dayAt(-2, 16, 0), "Gracias. Confirmado: priorizamos la estabilidad de la VPN esta semana."],
  ["s-d2-11", "soporte", "javier", dayAt(-2, 16, 45), "I'll prepare a short status update for tomorrow."],
  ["s-d2-12", "soporte", "pedro", dayAt(-2, 17, 30), "Perfecto, gracias a todos."],

  // ---- Soporte Interno — yesterday ----
  ["s-d1-1", "soporte", "sofia", dayAt(-1, 8, 40), "Buen día. El acceso al panel ya funciona para todos."],
  ["s-d1-2", "soporte", "javier", dayAt(-1, 9, 20), "VPN stayed stable overnight."],
  ["s-d1-3", "soporte", "pedro", dayAt(-1, 10, 5), "Excelente. ¿Cerramos los tickets abiertos?"],
  ["s-d1-4", "soporte", "carlos", dayAt(-1, 11, 0), "Sí, ciérrenlos y documenten la solución."],
  ["s-d1-5", "soporte", "ana", dayAt(-1, 12, 10), "Ya actualicé la base de conocimiento con los pasos."],
  ["s-d1-6", "soporte", "sofia", dayAt(-1, 15, 30), "Gracias Ana. Queda pendiente revisar el proveedor."],

  // ---- Soporte Interno — today ----
  ["s-t-1", "soporte", "pedro", todayAt(0.18), "Buenos días. Sin incidencias nuevas hoy."],
  ["s-t-2", "soporte", "javier", todayAt(0.42), "I'm monitoring the VPN dashboards."],
  ["s-t-3", "soporte", "sofia", todayAt(0.68), "¿Revisamos el informe mensual mañana?"],
  ["s-t-4", "soporte", "carlos", todayAt(0.9), "Sí, mañana a las 9."],
];

const groupByKey = new Map(GROUPS.map((group) => [group.key, group]));

/** Stable, valid UUIDs for messages (prefix + zero-padded counter). */
function messageId(index) {
  return `0e000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

const messages = MESSAGE_DEFS.map(
  ([key, groupKey, personKey, sentAt, body, messageType], index) => {
    const group = groupByKey.get(groupKey);
    const person = PEOPLE[personKey];
    if (group === undefined || person === undefined) {
      throw new Error(`Invalid demo message definition: ${key}`);
    }
    return {
      key,
      id: messageId(index + 1),
      groupKey,
      chatId: group.chatId,
      senderId: person.jid,
      senderName: person.name,
      sentAt: notFuture(sentAt),
      body,
      messageType: messageType ?? "text",
      fromMe: personKey === "carlos",
      whatsappMessageId: `DEMO-${String(index + 1).padStart(4, "0")}`,
    };
  },
);

const messageByKey = new Map(messages.map((message) => [message.key, message]));

function sourceRef(key) {
  const message = messageByKey.get(key);
  if (message === undefined) {
    throw new Error(`Unknown message key in summary: ${key}`);
  }
  return { messageId: message.id, sentAt: message.sentAt.toISOString() };
}

const lastMessageAt = notFuture(
  new Date(Math.max(...messages.map((message) => message.sentAt.getTime()))),
);

// ---------------------------------------------------------------------------
// Runs and summaries
// ---------------------------------------------------------------------------

const yesterdayStart = dayStart(-1);
const yesterdayEnd = dayStart(0);
const dayBeforeStart = dayStart(-2);
const dayBeforeEnd = dayStart(-1);

/** Keeps a synthetic timestamp inside (notBefore, now). */
function clampToNow(date, notBefore) {
  const clamped = notFuture(date);
  return clamped.getTime() < notBefore.getTime()
    ? new Date(notBefore)
    : clamped;
}

/*
 * Deliberate screenshot fiction: completed runs are stamped at 00:05 local
 * on the morning AFTER their window closes. Both groups' cutoff is 18:00,
 * so at 00:05 the real scheduler would not have created that window yet
 * (it fires at the cutoff, not at midnight). The demo keeps the 00:05 stamp
 * anyway so a "completed yesterday" run is always present regardless of
 * when the seed runs. The cutoff itself is NOT changed: groups.summary_time
 * stays 18:00. notFuture() only pulls the stamp back if seeding happens
 * within the first five minutes after local midnight.
 */
const run1Created = clampToNow(
  new Date(yesterdayEnd.getTime() + 5 * 60_000),
  yesterdayEnd,
);
const run1Updated = clampToNow(
  new Date(run1Created.getTime() + 2 * 60_000),
  run1Created,
);
const run2Created = clampToNow(
  new Date(yesterdayStart.getTime() + 5 * 60_000),
  yesterdayStart,
);
const run2Updated = clampToNow(
  new Date(run2Created.getTime() + 2 * 60_000),
  run2Created,
);
const clampedFailedEnd = notFuture(
  new Date(Math.max(now.getTime(), todayStart.getTime() + 60_000)),
);
// `end_at > start_at` is a schema CHECK, and that is the only ordering the
// schema needs. The clamp can collide with the start within ~1 s of local
// midnight (notFuture subtracts 1 s), so fall back to 1 ms past the start:
// strictly ordered for the CHECK, and at most 1 s ahead of the wall clock.
const failedEnd =
  clampedFailedEnd.getTime() > todayStart.getTime()
    ? clampedFailedEnd
    : new Date(todayStart.getTime() + 1);
const run3Created = clampToNow(
  new Date(
    todayStart.getTime() +
      Math.max(60_000, Math.min(2 * 3600_000, elapsedTodayMs / 2)),
  ),
  todayStart,
);
const run3Updated = clampToNow(
  new Date(run3Created.getTime() + 60_000),
  run3Created,
);

const RUNS = [
  {
    id: IDS.runs.acmeYesterday,
    groupId: IDS.groups.acme,
    kind: "scheduled",
    status: "completed",
    startAt: yesterdayStart,
    endAt: yesterdayEnd,
    timezone: DEMO_TIMEZONE,
    attempts: 1,
    instructions: null,
    errorCode: null,
    errorMessage: null,
    createdAt: run1Created,
    updatedAt: run1Updated,
  },
  {
    id: IDS.runs.soporteDayBefore,
    groupId: IDS.groups.soporte,
    kind: "scheduled",
    status: "completed",
    startAt: dayBeforeStart,
    endAt: dayBeforeEnd,
    timezone: DEMO_TIMEZONE,
    attempts: 1,
    instructions: null,
    errorCode: null,
    errorMessage: null,
    createdAt: run2Created,
    updatedAt: run2Updated,
  },
  {
    id: IDS.runs.acmeFailedToday,
    groupId: IDS.groups.acme,
    kind: "manual",
    status: "failed",
    startAt: todayStart,
    endAt: failedEnd,
    timezone: DEMO_TIMEZONE,
    attempts: 3,
    instructions:
      "Enfócate en decisiones, facturas y fechas de entrega.",
    errorCode: "provider_timeout",
    errorMessage: "The AI provider request timed out.",
    createdAt: run3Created,
    updatedAt: run3Updated,
  },
];

const SUMMARIES = [
  {
    id: IDS.summaries.acme,
    runId: IDS.runs.acmeYesterday,
    provider: MOCK_PROVIDER,
    model: MOCK_MODEL,
    createdAt: run1Updated,
    result: {
      overview:
        `El equipo de Acme Launch confirmó la fecha de lanzamiento para el ${LAUNCH_DATE_LABEL} y avanzó con la campaña. ` +
        "Se revisaron los precios de la página, quedó pendiente cerrar la factura del proveedor y se acordó una beta con cinco clientes.",
      keyDiscussions: [
        "Se revisó el plan de lanzamiento y la campaña de marketing.",
        "Se habló de la factura del proveedor y del calendario de contenidos.",
        "Se propuso una beta cerrada con cinco clientes antes del lanzamiento.",
      ],
      confirmedDecisions: [
        {
          text: `La fecha de lanzamiento queda confirmada para el ${LAUNCH_DATE_LABEL}.`,
          sourceRefs: [sourceRef("a-d1-2")],
        },
        {
          text: "Se publicará el anuncio en LinkedIn la semana del lanzamiento.",
          sourceRefs: [sourceRef("a-d1-12")],
        },
      ],
      proposals: [
        {
          text: "Ejecutar una beta cerrada con cinco clientes antes del lanzamiento.",
          sourceRefs: [sourceRef("a-d1-6")],
        },
      ],
      unresolvedQuestions: [
        {
          text: "¿Alguien revisó los precios de la página nueva?",
          sourceRefs: [sourceRef("a-d1-4")],
        },
      ],
      tasks: [
        {
          text: "Preparar la lista de clientes para la beta.",
          owner: "Diego Demo",
          dueDate: DUE_DATE,
          sourceRefs: [sourceRef("a-d1-8")],
        },
        {
          text: "Enviar la factura actualizada del proveedor antes del jueves.",
          owner: "Luis Demo",
          dueDate: null,
          sourceRefs: [sourceRef("a-d1-10")],
        },
      ],
      links: [
        {
          url: "https://example.com/acme/content-calendar",
          description: "Calendario de contenidos para el lanzamiento",
        },
      ],
      aiGenerated: true,
    },
  },
  {
    id: IDS.summaries.soporte,
    runId: IDS.runs.soporteDayBefore,
    provider: MOCK_PROVIDER,
    model: MOCK_MODEL,
    createdAt: run2Updated,
    result: {
      overview:
        "El equipo de soporte atendió dos tickets de acceso, restableció contraseñas y priorizó la estabilidad de la VPN interna. " +
        "Se documentó la configuración actual y se acordó preparar una propuesta para revisar el proveedor.",
      keyDiscussions: [
        "Se atendieron dos tickets por acceso al panel y se restablecieron contraseñas.",
        "La VPN del equipo de soporte se cayó varias veces durante el día.",
        "Se revisó una guía de diagnóstico de VPN.",
      ],
      confirmedDecisions: [
        {
          text: "Se prioriza la estabilidad de la VPN interna esta semana.",
          sourceRefs: [sourceRef("s-d2-10")],
        },
      ],
      proposals: [
        {
          text: "Revisar el proveedor de VPN esta semana.",
          sourceRefs: [sourceRef("s-d2-4")],
        },
      ],
      unresolvedQuestions: [
        {
          text: "¿Afecta la inestabilidad de la VPN a los clientes?",
          sourceRefs: [sourceRef("s-d2-7")],
        },
      ],
      tasks: [
        {
          text: "Documentar la configuración actual de la VPN.",
          owner: "Javier Demo",
          dueDate: null,
          sourceRefs: [sourceRef("s-d2-6")],
        },
        {
          text: "Preparar una propuesta para revisar el proveedor de VPN.",
          owner: null,
          dueDate: null,
          sourceRefs: [sourceRef("s-d2-5")],
        },
      ],
      links: [
        {
          url: "https://example.com/support/vpn-diagnostics",
          description: "Guía de diagnóstico de VPN",
        },
      ],
      aiGenerated: true,
    },
  },
];

// ---------------------------------------------------------------------------
// Password hashing (must match backend/src/lib/password.ts exactly)
// ---------------------------------------------------------------------------

function hashPassword(password) {
  const salt = randomBytes(16);
  const derived = scryptSync(password, salt, 64);
  return `scrypt:${salt.toString("hex")}:${derived.toString("hex")}`;
}

// ---------------------------------------------------------------------------
// Seed
// ---------------------------------------------------------------------------

async function main() {
  const target = readTarget();
  // Both guards run before a client exists: an unconfirmed run cannot even
  // open a connection, let alone change a row.
  requireConfirmation(target);
  const client = new Client({ connectionString: target.connectionString });

  try {
    await client.connect();
  } catch (error) {
    fail(
      `Could not connect to the demo database (${target.safeTarget}): ${
        error instanceof Error ? error.message : "unknown error"
      }`,
    );
  }

  try {
    // Defense in depth: verify the ACTUAL connected database, not only the URL.
    const current = await client.query("SELECT current_database() AS name");
    const connectedName = current.rows[0]?.name ?? "";
    if (!DEMO_DB_NAME_PATTERN.test(connectedName)) {
      fail(
        `Refusing to seed: connected database is "${connectedName}", which ` +
          'does not end in "_demo". No changes were made.',
      );
    }

    const tables = await client.query(
      `SELECT to_regclass('public.messages') AS messages,
              to_regclass('public.summary_runs') AS runs,
              to_regclass('public.admin_credentials') AS admins`,
    );
    if (
      tables.rows[0]?.messages === null ||
      tables.rows[0]?.runs === null ||
      tables.rows[0]?.admins === null
    ) {
      fail(
        `Database "${connectedName}" is missing the Summarly schema. Run ` +
          "`npm run migrate -w @summarly/backend up` against it first.",
      );
    }

    await client.query("BEGIN");

    // Empty EVERY row of the application tables, in FK-safe order. This is
    // a full wipe of the database, not a row-scoped cleanup: it is safe ONLY
    // because the database is disposable AND both guards passed (the name
    // ends in "_demo" and SUMMARLY_SEED_CONFIRM=yes was set). It all happens
    // inside this transaction, so a failure leaves the demo DB as it was.
    for (const table of EMPTIED_TABLES) {
      await client.query(`DELETE FROM ${table}`);
    }

    // ---- WhatsApp connection (connected, so the dashboard looks live) ----
    await client.query(
      `INSERT INTO whatsapp_connections
         (id, state, since, last_message_at, session_established)
       VALUES ($1, 'connected', $2, $3, true)`,
      [
        IDS.connection,
        notFuture(new Date(now.getTime() - 3 * 24 * 3600_000)),
        lastMessageAt,
      ],
    );

    // ---- Groups ----
    for (const group of GROUPS) {
      await client.query(
        `INSERT INTO groups
           (id, chat_id, name, monitored, timezone, summary_time)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          group.id,
          group.chatId,
          group.name,
          group.monitored,
          DEMO_TIMEZONE,
          "18:00",
        ],
      );
    }

    // ---- Rosters: MONITORED groups only (migration 0006) ----
    // `Equipo Ventas` is unmonitored, so it gets no roster rows: a row whose
    // chat_id has no monitored group is exactly the invalid state the
    // 0006 cleanup migration removes. One member of each monitored group
    // has left (active = false), for 12 rows in total.
    for (const group of GROUPS.filter((candidate) => candidate.monitored)) {
      for (const [personKey, isAdmin, active] of MEMBERS[group.key]) {
        const person = PEOPLE[personKey];
        await client.query(
          `INSERT INTO group_members
             (chat_id, user_id, name, phone, is_admin, active)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            group.chatId,
            person.jid,
            person.name,
            person.phone,
            isAdmin,
            active,
          ],
        );
      }
    }

    // ---- One admin display-name override (demonstrates the feature) ----
    await client.query(
      `INSERT INTO contact_overrides (contact_id, name) VALUES ($1, $2)`,
      [PEOPLE.ana.phone, "Ana Demo (PM)"],
    );

    // ---- Messages ----
    for (const message of messages) {
      await client.query(
        `INSERT INTO messages
           (id, connection_id, chat_id, whatsapp_message_id, sender_id,
            sender_name, sent_at, body, message_type, from_me)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          message.id,
          IDS.connection,
          message.chatId,
          message.whatsappMessageId,
          message.senderId,
          message.senderName,
          message.sentAt,
          message.body,
          message.messageType,
          message.fromMe,
        ],
      );
    }

    // ---- Summary runs ----
    for (const run of RUNS) {
      await client.query(
        `INSERT INTO summary_runs
           (id, group_id, kind, status, start_at, end_at, timezone, attempts,
            instructions, error_code, error_message, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [
          run.id,
          run.groupId,
          run.kind,
          run.status,
          run.startAt,
          run.endAt,
          run.timezone,
          run.attempts,
          run.instructions,
          run.errorCode,
          run.errorMessage,
          run.createdAt,
          run.updatedAt,
        ],
      );
    }

    // ---- Summaries (validated SummaryResult JSON) ----
    for (const summary of SUMMARIES) {
      await client.query(
        `INSERT INTO summaries (id, run_id, provider, model, result, created_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
        [
          summary.id,
          summary.runId,
          summary.provider,
          summary.model,
          JSON.stringify(summary.result),
          summary.createdAt,
        ],
      );
    }

    // ---- AI provider configuration (mock adapter) ----
    await client.query(
      `INSERT INTO ai_provider_configs
         (id, provider, model, base_url, api_key_encrypted)
       VALUES ($1, $2, $3, NULL, NULL)`,
      [IDS.providerConfig, MOCK_PROVIDER, MOCK_MODEL],
    );

    // ---- Administrator (demo-only password, intentionally public) ----
    await client.query(
      `INSERT INTO admin_credentials
         (id, password_hash, recovery_code_hashes)
       VALUES ($1, $2, $3::text[])`,
      [IDS.adminCredentials, hashPassword(DEMO_PASSWORD), []],
    );

    // ---- Global settings ----
    await client.query(
      `INSERT INTO app_settings (id, default_timezone, default_date_format)
       VALUES (1, $1, $2)`,
      [DEMO_TIMEZONE, DEMO_DATE_FORMAT],
    );

    await client.query("COMMIT");
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // The original error is the one worth reporting.
    }
    await client.end();
    fail(error instanceof Error ? error.message : String(error));
  }

  // ---- Report (counts only; no message content) ----
  try {
    const counts = await client.query(
      `SELECT
         (SELECT count(*)::int FROM groups) AS groups,
         (SELECT count(*)::int FROM groups WHERE monitored) AS monitored_groups,
         (SELECT count(*)::int FROM group_members) AS members,
         (SELECT count(*)::int FROM group_members gm
            WHERE NOT EXISTS (
              SELECT 1 FROM groups g
              WHERE g.chat_id = gm.chat_id AND g.monitored
            )) AS unmonitored_members,
         (SELECT count(*)::int FROM messages) AS messages,
         (SELECT count(*)::int FROM messages WHERE message_type = 'link') AS links,
         (SELECT count(*)::int FROM messages WHERE from_me) AS from_me,
         (SELECT count(*)::int FROM summary_runs) AS runs,
         (SELECT count(*)::int FROM summary_runs WHERE status = 'completed') AS completed_runs,
         (SELECT count(*)::int FROM summary_runs WHERE status = 'failed') AS failed_runs,
         (SELECT count(*)::int FROM summaries) AS summaries`,
    );
    const row = counts.rows[0];
    console.log("");
    console.log("Summarly demo data seeded successfully.");
    console.log(`  Database:        ${target.safeTarget}`);
    console.log(`  Groups:          ${row.groups} (${row.monitored_groups} monitored)`);
    console.log(
      `  Members:         ${row.members} (monitored groups only; ` +
        `${row.unmonitored_members} rows for unmonitored groups)`,
    );
    console.log(`  Messages:        ${row.messages} (${row.links} links, ${row.from_me} from me)`);
    console.log(
      `  Summary runs:    ${row.runs} (${row.completed_runs} completed, ${row.failed_runs} failed)`,
    );
    console.log(`  Summaries:       ${row.summaries}`);
    console.log(`  Provider/model:  ${MOCK_PROVIDER} / ${MOCK_MODEL}`);
    console.log(`  Demo login:      ${DEMO_PASSWORD}`);
    console.log("");
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  fail(error instanceof Error ? error.message : String(error));
});
