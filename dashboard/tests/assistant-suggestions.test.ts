import assert from "node:assert/strict";
import { test } from "node:test";
import type { ContactSummary, Group } from "@summarly/contracts";
import {
  buildAssistantSuggestions,
  MAX_ASSISTANT_SUGGESTIONS,
} from "../src/lib/assistant-suggestions.ts";

/**
 * The assistant's suggestion chips must be answerable on ANY installation.
 *
 * The dashboard previously hardcoded one developer's data ("Grupo prueba",
 * "Carlos"), so on every other install a chip asked about a group or person
 * that does not exist. The chips are now derived from the installation's
 * monitored groups and observed contacts; these tests pin the derivation and
 * the empty/degraded states.
 *
 * A chip must also RESOLVE. The backend parser normalizes names (accents,
 * case, punctuation), matches contacts on single words of their name ("Ana"
 * for "Ana Demo"), lets the LONGEST match win, and asks for a clarification
 * only when two different people match at the same length. The builder
 * simulates that tie-break, so the tests below cover both outcomes: a chip
 * kept when its full name outranks another person's single word, and a chip
 * dropped when the longest match is a tie.
 */

function group(overrides: Partial<Group> & { name: string }): Group {
  return {
    id: `group-${overrides.name}`,
    chatId: null,
    monitored: true,
    timezone: "UTC",
    summaryTime: null,
    historyImport: null,
    ...overrides,
  };
}

function contact(
  overrides: Partial<ContactSummary> & { name: string | null },
): ContactSummary {
  return {
    id: `contact-${overrides.name ?? "nameless"}`,
    phone: null,
    groups: [{ id: "g-acme", name: "Acme Launch" }],
    messageCount: 3,
    lastMessageAt: "2026-01-01T10:00:00.000Z",
    ...overrides,
  };
}

const GROUPS: readonly Group[] = [
  group({ name: "Soporte Interno", id: "g-soporte" }),
  group({ name: "Acme Launch", id: "g-acme" }),
  group({ name: "Archived Chat", id: "g-archived", monitored: false }),
];

const CONTACTS: readonly ContactSummary[] = [
  contact({ name: "Carlos Demo", id: "c-carlos" }),
  contact({ name: "Ana Demo (PM)", id: "c-ana" }),
];

test("chips quote a real monitored group and a real contact", () => {
  const suggestions = buildAssistantSuggestions({
    groups: GROUPS,
    contacts: CONTACTS,
  });
  assert.deepEqual(suggestions, [
    "Summarize Acme Launch today",
    "Which groups does Ana Demo (PM) participate in?",
  ]);

  // Stronger than "not the demo names": every quoted name comes from the
  // input data the admin can see.
  const knownNames = [
    ...GROUPS.map((entry) => entry.name),
    ...CONTACTS.flatMap((entry) => (entry.name === null ? [] : [entry.name])),
  ];
  for (const prompt of suggestions) {
    assert.ok(
      knownNames.some((name) => prompt.includes(name)),
      `chip quotes a name that is not in the data: ${prompt}`,
    );
  }
});

test("chips are deterministic regardless of API ordering", () => {
  const reversed = buildAssistantSuggestions({
    groups: [...GROUPS].reverse(),
    contacts: [...CONTACTS].reverse(),
  });
  assert.deepEqual(reversed, [
    "Summarize Acme Launch today",
    "Which groups does Ana Demo (PM) participate in?",
  ]);
});

test("no chips and no invented names when there is nothing to ask about", () => {
  assert.deepEqual(
    buildAssistantSuggestions({ groups: [], contacts: [] }),
    [],
  );

  const suggestions = buildAssistantSuggestions({
    groups: [group({ name: "Archived Chat", monitored: false })],
    contacts: [contact({ name: null }), contact({ name: "Left Group", groups: [] })],
  });
  const demoNames = ["Grupo prueba", "Carlos", "Ana Demo", "Acme Launch"];
  for (const prompt of suggestions) {
    assert.equal(
      demoNames.some((name) => prompt.includes(name)),
      false,
      `a demo name was invented: ${prompt}`,
    );
  }
  assert.deepEqual(suggestions, []);
});

test("a failed contacts request still offers the group chip", () => {
  assert.deepEqual(
    buildAssistantSuggestions({ groups: GROUPS, contacts: null }),
    ["Summarize Acme Launch today"],
  );
});

test("a failed groups request still offers the contact chip", () => {
  assert.deepEqual(
    buildAssistantSuggestions({ groups: [], contacts: CONTACTS }),
    ["Which groups does Ana Demo (PM) participate in?"],
  );
});

test("unnamed and group-less contacts are never suggested", () => {
  assert.deepEqual(
    buildAssistantSuggestions({
      groups: [],
      contacts: [
        contact({ name: null }),
        contact({ name: "No Groups", groups: [] }),
        contact({ name: "   " }),
      ],
    }),
    [],
  );
});

test("a contact name shared by two people is skipped (would ask a clarification)", () => {
  assert.deepEqual(
    buildAssistantSuggestions({
      groups: [],
      contacts: [
        contact({ name: "Alex Twin", id: "c-1" }),
        contact({ name: "Alex Twin", id: "c-2" }),
        contact({ name: "Zoe Real", id: "c-3" }),
      ],
    }),
    ["Which groups does Zoe Real participate in?"],
  );
});

test("a first name shared with a longer full name keeps the longer contact", () => {
  // Prompt for "Ana" is "... ana ...": "Ana Demo"'s alias "ana" is 3 = 3,
  // so the parser would ask which person is meant and the "Ana" chip is
  // dropped. Prompt for "Ana Demo" is "... ana demo ...": the other
  // contact's "ana" is 3 < 8, so longest-match-wins resolves it and the
  // "Ana Demo" chip survives.
  assert.deepEqual(
    buildAssistantSuggestions({
      groups: [],
      contacts: [
        contact({ name: "Ana", id: "c-1" }),
        contact({ name: "Ana Demo", id: "c-2" }),
      ],
    }),
    ["Which groups does Ana Demo participate in?"],
  );
});

test("accent and case variants of the same name are skipped", () => {
  // Identical after the parser's normalization (NFD + combining-mark strip
  // + lowercase), so both match at the same length and neither chip can be
  // answered without a clarification.
  assert.deepEqual(
    buildAssistantSuggestions({
      groups: [],
      contacts: [
        contact({ name: "Jose Perez", id: "c-1" }),
        contact({ name: "José Pérez", id: "c-2" }),
      ],
    }),
    [],
  );
});

test("a shared word alias is a tie only for the shorter name", () => {
  // "demo" is a word alias of both names. Prompt for "Demo" is "... demo
  // ..." (4 = 4): tie, dropped. Prompt for "Ana Demo" contains its full
  // name (8 > 4): resolved, kept.
  assert.deepEqual(
    buildAssistantSuggestions({
      groups: [],
      contacts: [
        contact({ name: "Demo", id: "c-1" }),
        contact({ name: "Ana Demo", id: "c-2" }),
      ],
    }),
    ["Which groups does Ana Demo participate in?"],
  );
});

test("a shared surname word loses to the longer full name (longest match wins)", () => {
  // Both contacts share the word "demo", but the prompt quotes the full
  // name "ana demo pm" (11 chars) while "Carlos Demo" only matches "demo"
  // (4). The parser resolves the chip; it does not ask for a clarification.
  assert.deepEqual(
    buildAssistantSuggestions({
      groups: [],
      contacts: [
        contact({ name: "Ana Demo (PM)", id: "c-1" }),
        contact({ name: "Carlos Demo", id: "c-2" }),
        contact({ name: "Zoe Real", id: "c-3" }),
      ],
    }),
    ["Which groups does Ana Demo (PM) participate in?"],
  );
});

test("a roster where everyone shares a word still yields the longest name", () => {
  // The demo roster: six contacts share the alias "demo". Only the chip
  // whose full name is the unique longest match is offered, and it is the
  // alphabetically first of the answerable ones.
  const roster = [
    contact({ name: "Ana Demo (PM)", id: "c-1" }),
    contact({ name: "Carlos Demo", id: "c-2" }),
    contact({ name: "Luis Demo", id: "c-3" }),
    contact({ name: "María Demo", id: "c-4" }),
    contact({ name: "Elena Demo", id: "c-5" }),
    contact({ name: "Diego Demo", id: "c-6" }),
  ];
  const suggestions = buildAssistantSuggestions({ groups: [], contacts: roster });
  assert.deepEqual(suggestions, [
    "Which groups does Ana Demo (PM) participate in?",
  ]);
  assert.equal(suggestions.length, 1);
});

test("a name that normalizes to nothing is rejected", () => {
  // Emoji- and punctuation-only names normalize to "" and can never be
  // matched by the parser, so they are not offered.
  assert.deepEqual(
    buildAssistantSuggestions({
      groups: [group({ name: "🎉🎉" }), group({ name: "..." })],
      contacts: [contact({ name: "✨✨" }), contact({ name: " - " })],
    }),
    [],
  );

  assert.deepEqual(
    buildAssistantSuggestions({
      groups: [group({ name: "🎉🎉" }), group({ name: "Acme Launch" })],
      contacts: [contact({ name: "✨✨" }), contact({ name: "Ana Torres" })],
    }),
    [
      "Summarize Acme Launch today",
      "Which groups does Ana Torres participate in?",
    ],
  );
});

test("a parser stopword does not create a false collision", () => {
  // "chat" is a parser stopword, so it is not a single-word alias of
  // "Chat Support" and cannot match the contact literally named "Chat".
  // Only "support" is an alias there, and it is absent from the prompt.
  assert.deepEqual(
    buildAssistantSuggestions({
      groups: [],
      contacts: [
        contact({ name: "Chat", id: "c-1" }),
        contact({ name: "Chat Support", id: "c-2" }),
      ],
    }),
    ["Which groups does Chat participate in?"],
  );
});

test("a group named Summarize masks the trigger in every summary chip", () => {
  // The chip "Summarize Summarize today" masks BOTH "summarize" spans, and
  // "Summarize Acme Launch today" masks its leading trigger too, because the
  // group "Summarize" is a whole-word name match there as well. The parser
  // therefore answers BOTH prompts with help text, so no summary chip is
  // offered. (A chip for "Acme Launch" would look useful but be broken.)
  assert.deepEqual(
    buildAssistantSuggestions({
      groups: [
        group({ name: "Summarize", id: "g-summarize" }),
        group({ name: "Acme Launch", id: "g-acme" }),
      ],
      contacts: [],
    }),
    [],
  );
});

test("a contact named Summarize hides the summary chip but keeps the membership chip", () => {
  // The parser masks every name, not just the one it picks, so the summary
  // chip's trigger is eaten and the chip is dropped. The membership chip
  // "Which groups does Summarize participate in?" masks the contact name
  // and still sees "groups", so the parser resolves it to contact_groups
  // and the chip stays useful.
  assert.deepEqual(
    buildAssistantSuggestions({
      groups: [group({ name: "Acme Launch", id: "g-acme" })],
      contacts: [contact({ name: "Summarize", id: "c-summarize" })],
    }),
    ["Which groups does Summarize participate in?"],
  );
});

test("a group named Today rejects every summary chip (the period would be masked)", () => {
  // "today" is masked in both summary prompts: the chip would promise
  // "today" while the parser falls back to the default last-24h period.
  assert.deepEqual(
    buildAssistantSuggestions({
      groups: [
        group({ name: "Today", id: "g-today" }),
        group({ name: "Acme Launch", id: "g-acme" }),
      ],
      contacts: [],
    }),
    [],
  );

  // The membership chip depends on "groups", not on a period, so it is
  // unaffected by a group called "Today".
  assert.deepEqual(
    buildAssistantSuggestions({
      groups: [
        group({ name: "Today", id: "g-today" }),
        group({ name: "Acme Launch", id: "g-acme" }),
      ],
      contacts: [contact({ name: "Ana Torres", id: "c-ana" })],
    }),
    ["Which groups does Ana Torres participate in?"],
  );
});

test("the chip row stays bounded", () => {
  assert.ok(MAX_ASSISTANT_SUGGESTIONS <= 3, "the chip row must stay compact");
  assert.ok(
    buildAssistantSuggestions({ groups: GROUPS, contacts: CONTACTS }).length <=
      MAX_ASSISTANT_SUGGESTIONS,
  );
});
