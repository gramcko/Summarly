import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

/**
 * Every dashboard form must be a POST form.
 *
 * The forms are React-controlled: they declare `onSubmit` (which calls
 * `preventDefault`) AND `method="post"`. Without the `method`, the HTML
 * default of GET applies whenever React has not hydrated yet (slow dev
 * compile, blocked JS, JS disabled). Pressing Enter then performs a NATIVE
 * submission and the field values become query-string parameters — visible
 * in the URL bar, history, the Next server log, and any reverse proxy log. A
 * password or AI provider API key would leak that way.
 *
 * With `method="post"` the native submission carries the field values in
 * the request BODY. A page route has no POST handler, so Next answers by
 * re-rendering the prerendered page (observed on Next 16.4.6: `POST /login`
 * -> 200, no `Set-Cookie`, the submitted value absent from the returned
 * body, and no query string in the request line). The submission is a dead
 * end, and the values never reach the URL, browser history, or access logs.
 * Hydrated behaviour is unchanged: React still calls `preventDefault` before
 * anything is sent.
 *
 * The dashboard has no DOM test environment (see `ui-wiring.test.ts`), and
 * these are client components, so the assertion reads the sources and
 * inspects the `<form ...>` opening tags.
 */

const SRC_URL = new URL("../src/", import.meta.url);
const SRC_DIR = fileURLToPath(SRC_URL);

/**
 * Files that are expected to own a form. Listed explicitly so a rename or a
 * deletion cannot silently drop a form from this check.
 */
const FORM_FILES = [
  "app/(auth)/login/page.tsx",
  "app/(auth)/recover/page.tsx",
  "app/(auth)/setup/page.tsx",
  "components/assistant/AssistantChat.tsx",
  "components/contacts/ContactDetailView.tsx",
  "components/groups/GroupSettingsCard.tsx",
  "components/groups/MessagesTab.tsx",
  "components/runs/RequestRunForm.tsx",
  "components/settings/DefaultDateFormatForm.tsx",
  "components/settings/DefaultTimezoneForm.tsx",
  "components/settings/ProviderForm.tsx",
] as const;

/**
 * End index of the JSX opening tag starting at `openAt`: the first `>` at
 * brace depth 0 and outside a string literal, because attribute values such
 * as `onSubmit={(event) => ...}` contain `>` characters.
 */
function openingTagEnd(source: string, openAt: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let index = openAt; index < source.length; index += 1) {
    const char = source[index];
    if (quote !== null) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      continue;
    }
    if (char === "{") depth += 1;
    else if (char === "}") depth -= 1;
    else if (char === ">" && depth === 0) return index;
  }
  return -1;
}

/** Every `<form ...>` opening tag in a source file. */
function formOpeningTags(source: string): string[] {
  const tags: string[] = [];
  for (const match of source.matchAll(/<form\b/g)) {
    const openAt = match.index;
    const closeAt = openingTagEnd(source, openAt);
    assert.ok(closeAt > openAt, `malformed <form> opening tag at offset ${openAt}`);
    tags.push(source.slice(openAt, closeAt + 1));
  }
  return tags;
}

/** Every `.tsx` file under `src/`, relative to it and slash-separated. */
async function tsxSources(): Promise<Array<{ path: string; source: string }>> {
  const entries = await readdir(SRC_DIR, { recursive: true });
  const files = entries
    .map((entry) => entry.replace(/\\/g, "/"))
    .filter((entry) => entry.endsWith(".tsx"));
  return Promise.all(
    files.map(async (path) => ({
      path,
      source: await readFile(join(SRC_DIR, path), "utf8"),
    })),
  );
}

test("every dashboard form is a POST form", async () => {
  const sources = await tsxSources();
  const withForms = sources.filter(
    (file) => formOpeningTags(file.source).length > 0,
  );

  // Guard against a scan that silently matches nothing.
  for (const expected of FORM_FILES) {
    assert.ok(
      withForms.some((file) => file.path === expected),
      `${expected} no longer declares a <form> (update FORM_FILES)`,
    );
  }

  let formCount = 0;
  for (const file of withForms) {
    for (const tag of formOpeningTags(file.source)) {
      formCount += 1;
      assert.match(
        tag,
        /\bmethod="post"/,
        `${file.path}: a form without method="post" falls back to a native GET ` +
          `submission (field values leak into the URL and logs): ${tag}`,
      );
      assert.match(
        tag,
        /\bonSubmit=/,
        `${file.path}: the form must keep its onSubmit handler`,
      );
    }
  }

  assert.equal(
    formCount,
    FORM_FILES.length,
    "the number of dashboard forms changed; add the new form to FORM_FILES " +
      "and make sure it uses method=\"post\"",
  );
});
