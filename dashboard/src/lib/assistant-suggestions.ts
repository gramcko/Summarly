import type { ContactSummary, Group } from "@summarly/contracts";

/**
 * Starter prompts for the dashboard assistant, derived from THIS
 * installation's data.
 *
 * The assistant is deterministic and resolves groups and contacts by the
 * names stored on the backend, so a prompt may only quote names the admin
 * can already see. Hardcoding a demo group or person would ask about
 * something that does not exist on any other install.
 *
 * The two supported phrasings are exactly the ones the backend parser
 * understands:
 * - "Summarize <monitored group> today" -> summary intent (today's period);
 * - "Which groups does <contact> participate in?" -> membership intent.
 *
 * A prompt the parser cannot resolve to exactly one entity is worse than no
 * prompt: it answers with a clarification (or about the wrong person), so
 * the chip looks broken. The builder therefore does not compare names as
 * plain strings. It runs the parser's own match against the exact prompt the
 * chip would send — same normalization, same single-word contact aliases,
 * same longest-match-wins rule — and only offers a chip when its entity is
 * the unique longest match.
 */

export interface AssistantSuggestionInput {
  /** Every group the API returned; only monitored ones are suggested. */
  groups: readonly Group[];
  /**
   * Contacts observed on monitored rosters. `null` while the contacts
   * request is still running or when it failed: the group prompt is then
   * still offered instead of hiding every chip.
   */
  contacts: readonly ContactSummary[] | null;
}

/** Chips stay a single compact row on small screens. */
export const MAX_ASSISTANT_SUGGESTIONS = 2;

/**
 * The following normalization/alias helpers MUST stay in sync with
 * `backend/src/lib/assistant/parser.ts`. The dashboard cannot import from
 * the backend workspace, so the rules are duplicated here; if the parser
 * changes its normalization, aliases, or stopwords, a chip could name an
 * entity the parser resolves differently (or fail to match at all).
 */

/**
 * Mirrors `MIN_CONTACT_ALIAS_LENGTH` in the parser: "Al"/"Jo" are too short;
 * three letters is the minimum, so "Ana" is an alias.
 */
const MIN_CONTACT_ALIAS_LENGTH = 3;

const WORD_CHAR = /[\p{L}\p{N}]/u;
const LETTER = /\p{L}/u;

/**
 * Mirrors `normalizeText` in `parser.ts`: decompose with NFD, strip
 * combining marks, lowercase, treat every non-letter/non-digit character
 * (punctuation, emoji, whitespace) as a word separator, collapse separator
 * runs into one space, and trim. An emoji-only or punctuation-only name
 * normalizes to `""`, which the parser can never match.
 */
function normalizeName(label: string): string {
  let normalized = "";
  for (let index = 0; index < label.length; index += 1) {
    const char = label[index] ?? "";
    const stripped = char
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
    for (const part of stripped) {
      if (WORD_CHAR.test(part)) {
        normalized += part;
      } else if (normalized.length > 0 && !normalized.endsWith(" ")) {
        // Punctuation separates words rather than gluing them together.
        normalized += " ";
      }
    }
  }
  return normalized.endsWith(" ") ? normalized.slice(0, -1) : normalized;
}

/**
 * Words that carry no search meaning. Copied verbatim from `STOPWORDS` in
 * `parser.ts`: the parser refuses to use them as single-word contact
 * aliases, so they must not count as a match here either.
 */
const STOPWORDS = new Set<string>([
  // English function words + triggers
  "a", "an", "the", "do", "does", "did", "doing", "is", "are", "was", "were",
  "be", "been", "am", "i", "you", "he", "she", "it", "we", "they", "me", "my",
  "your", "our", "their", "his", "her", "its", "this", "that", "these", "those",
  "of", "in", "on", "at", "to", "for", "from", "with", "about", "into", "over",
  "under", "and", "or", "but", "if", "then", "than", "so", "as", "by", "please",
  "thanks", "thank", "hi", "hello", "hey", "ok", "okay", "can", "could", "would",
  "should", "will", "shall", "may", "might", "must", "have", "has", "had", "any",
  "some", "all", "something", "anything", "someone", "anyone", "tell", "show",
  "find", "get", "give", "list", "know", "want", "need", "say", "says", "said",
  "saying", "mention", "mentions", "mentioned", "talk", "talks", "talked",
  "talking", "write", "writes", "wrote", "written", "when", "what", "which",
  "who", "whom", "whose", "why", "how", "where", "today", "yesterday", "week",
  "weeks", "last", "past", "hour", "hours", "day", "days", "group", "groups",
  "chat", "chats", "message", "messages", "summary", "summaries", "summarize",
  "summarise", "search", "resume", "participant", "participants", "member",
  "members", "participate", "participates", "participated", "participating",
  "belong", "belongs", "part", "recent", "recently", "latest", "newest", "24",
  "24h", "7", "7d",
  // Spanish function words + triggers
  "el", "la", "los", "las", "un", "una", "unos", "unas", "de", "del", "al", "a",
  "en", "con", "por", "para", "sobre", "acerca", "entre", "y", "o", "u", "que",
  "quien", "quienes", "cual", "cuales", "como", "cuando", "donde", "porque",
  "si", "no", "se", "su", "sus", "mi", "mis", "tu", "tus", "le", "les", "lo",
  "me", "te", "nos", "os", "es", "son", "era", "eran", "fue", "fueron", "ser",
  "estar", "esta", "este", "esto", "estas", "estos", "hay", "ha", "han", "he",
  "has", "habia", "hizo", "hacer", "haz", "dame", "dime", "muestra", "muestrame",
  "busca", "buscar", "buscame", "encuentra", "encontrar", "ver", "saber",
  "quiero", "necesito", "puede", "puedes", "podrias", "favor", "gracias", "hola",
  "buenas", "vale", "hoy", "ayer", "semana", "semanas", "ultima", "ultimas",
  "ultimo", "ultimos", "pasado", "pasada", "hora", "horas", "dia", "dias",
  "grupo", "grupos", "mensaje", "mensajes", "resumen", "resumenes", "resumir",
  "resume", "participa", "participan", "participo", "participaron",
  "participacion", "miembro", "miembros", "pertenece", "pertenecen", "parte",
  "dijo", "dijeron", "dice", "dicen", "hablo", "hablaron", "habla", "hablan",
  "escribio", "escribieron", "escribe", "escriben", "menciono", "mencionaron",
  "menciona", "mencionan",
]);

/**
 * Single words of a contact name the parser also accepts on their own.
 * Mirrors `contactAliases` in `parser.ts`: every word of at least three
 * characters that contains a letter and is not a stopword. Digit-only words
 * ("2026") and stopwords ("grupo") are excluded, so they never become a
 * person.
 */
function contactAliases(normalized: string): string[] {
  if (normalized === "") return [];
  const aliases = new Set<string>();
  for (const word of normalized.split(" ")) {
    if (word.length < MIN_CONTACT_ALIAS_LENGTH) continue;
    if (!LETTER.test(word)) continue;
    if (STOPWORDS.has(word)) continue;
    aliases.add(word);
  }
  return [...aliases];
}

/**
 * Every normalized form the parser can resolve to this name: the whole name
 * always, plus the single-word aliases for contacts. Groups match by full
 * name only (a generic word taken from a group name would match several
 * groups at once). Empty names yield no forms: they cannot be matched.
 */
function nameForms(normalized: string, withAliases: boolean): string[] {
  if (normalized === "") return [];
  return withAliases ? [normalized, ...contactAliases(normalized)] : [normalized];
}

/**
 * True when `needle` occurs in `haystack` surrounded by spaces or string
 * ends, mirroring the boundary check in the parser's `findMatches`.
 */
function occursAsWord(haystack: string, needle: string): boolean {
  if (needle === "") return false;
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) return false;
    const before = at === 0 ? undefined : haystack[at - 1];
    const after = haystack[at + needle.length];
    const boundaryBefore = before === undefined || before === " ";
    const boundaryAfter = after === undefined || after === " ";
    if (boundaryBefore && boundaryAfter) return true;
    from = at + 1;
  }
}

/**
 * Blanks out every whole-word occurrence of the given name forms, the way
 * `parseAssistantMessage` masks matched names before `detectIntent` and
 * `detectPeriod` run. Both kinds (groups and contacts) are masked together,
 * because the parser masks every match it finds, not only the one it picks.
 *
 * MUST stay in sync with the masking step in
 * `backend/src/lib/assistant/parser.ts`: same forms (a monitored group's
 * normalized full name; a named contact's full name plus single-word
 * aliases) and the same space-delimited whole-word boundary as
 * `findMatches`. Overlapping matches simply union their spans.
 */
function maskNameSpans(prompt: string, forms: readonly string[]): string {
  const covered = new Array<boolean>(prompt.length).fill(false);
  for (const form of forms) {
    if (form === "") continue;
    let from = 0;
    for (;;) {
      const at = prompt.indexOf(form, from);
      if (at === -1) break;
      const before = at === 0 ? undefined : prompt[at - 1];
      const after = prompt[at + form.length];
      const boundaryBefore = before === undefined || before === " ";
      const boundaryAfter = after === undefined || after === " ";
      if (boundaryBefore && boundaryAfter) {
        for (let index = at; index < at + form.length; index += 1) {
          covered[index] = true;
        }
      }
      from = at + 1;
    }
  }
  let masked = "";
  for (let index = 0; index < prompt.length; index += 1) {
    masked += covered[index] === true ? " " : (prompt[index] ?? "");
  }
  return masked;
}

/**
 * Length of the longest form of one entity that occurs in the normalized
 * prompt — exactly the length the parser's longest-match tie-break gives
 * that entity. Zero when the entity does not appear at all.
 */
function longestMatch(prompt: string, forms: readonly string[]): number {
  let longest = 0;
  for (const form of forms) {
    if (form.length > longest && occursAsWord(prompt, form)) {
      longest = form.length;
    }
  }
  return longest;
}

interface NameEntry<T> {
  entity: T;
  /** Normalized full name; never empty (empty names are dropped). */
  normalized: string;
  /** Forms the parser can match: the full name, plus contact aliases. */
  forms: readonly string[];
}

/**
 * Drops entities whose name normalizes to nothing (emoji/punctuation only),
 * since the parser can never match them.
 */
function nameEntries<T>(
  entities: readonly T[],
  nameOf: (entity: T) => string,
  withAliases: boolean,
): Array<NameEntry<T>> {
  const entries: Array<NameEntry<T>> = [];
  for (const entity of entities) {
    const normalized = normalizeName(nameOf(entity));
    const forms = nameForms(normalized, withAliases);
    if (forms.length === 0) continue;
    entries.push({ entity, normalized, forms });
  }
  return entries;
}

/**
 * Would the parser resolve this prompt to exactly this entity?
 *
 * Mirrors `bestMatch` in `parser.ts`: the candidate's own longest match is
 * its normalized full name (always present in the prompt, and never shorter
 * than one of its word aliases). The candidate wins only when no OTHER
 * entity of the same kind matches a span at least that long — equal length
 * between different entities is the parser's clarification, and a longer
 * match means the prompt would answer about someone else.
 *
 * This is only the tie half of the check; the caller also runs
 * `survivesMasking`, which covers the parser's masking step.
 */
function resolvesUnambiguously<T>(
  candidate: NameEntry<T>,
  promptText: string,
  entries: ReadonlyArray<NameEntry<T>>,
): boolean {
  const prompt = normalizeName(promptText);
  const score = candidate.normalized.length;
  return entries.every(
    (other) => other === candidate || longestMatch(prompt, other.forms) < score,
  );
}

function byName(left: { name: string }, right: { name: string }): number {
  return left.name.localeCompare(right.name);
}

/** One requirement: at least one of these words must survive masking. */
type MaskRequirement = readonly string[];

/**
 * Words the summary chip depends on after the parser masks names: a summary
 * trigger (`/\bsummar/` in the parser accepts both spellings) and the
 * period word. Without the period the reply silently falls back to
 * `DEFAULT_SUMMARY_PERIOD` ("last_24h") while the chip promises "today".
 */
const SUMMARY_CHIP_REQUIREMENTS: readonly MaskRequirement[] = [
  ["summarize", "summarise"],
  ["today"],
];

/** The membership chip depends on its `which groups` trigger. */
const MEMBERSHIP_CHIP_REQUIREMENTS: readonly MaskRequirement[] = [["groups"]];

/**
 * Every normalized form the parser masks out of a prompt: monitored groups
 * by full name, named contacts by full name and single-word alias. Both
 * kinds are included for every chip, because the parser masks all matches
 * regardless of which intent the prompt uses.
 *
 * Callers pass what they know: a failed contacts request yields no contact
 * forms, so the check is as faithful as the available data allows.
 */
function maskingForms(
  groups: readonly Group[],
  contacts: readonly ContactSummary[],
): string[] {
  const forms = new Set<string>();
  const collect = (entries: ReadonlyArray<NameEntry<unknown>>): void => {
    for (const entry of entries) {
      for (const form of entry.forms) forms.add(form);
    }
  };
  collect(
    nameEntries(
      groups.filter((group) => group.monitored),
      (group) => group.name,
      false,
    ),
  );
  collect(
    nameEntries(
      contacts.filter(isNamedContact),
      (contact) => contact.name,
      true,
    ),
  );
  return [...forms];
}

/**
 * Would the words this chip depends on still reach the parser's intent and
 * period detection?
 *
 * `parseAssistantMessage` masks every matched name span before calling
 * `detectIntent`/`detectPeriod`, so a group named "Summarize" or "Today"
 * (or a contact named "Summarize") swallows the chip's own trigger word and
 * the chip answers with help text or the wrong period. This mirrors that
 * masking step; the two must stay in sync with
 * `backend/src/lib/assistant/parser.ts`.
 */
function survivesMasking(
  promptText: string,
  maskForms: readonly string[],
  requirements: readonly MaskRequirement[],
): boolean {
  const masked = maskNameSpans(normalizeName(promptText), maskForms);
  return requirements.every((alternatives) =>
    alternatives.some((word) => occursAsWord(masked, word)),
  );
}

/**
 * The first monitored group the parser can resolve unambiguously.
 * Deterministic, so the chip does not change between reloads.
 *
 * Only monitored groups take part: they are the only ones in the parser's
 * input, and groups match by full name only. Contacts take part in the
 * masking check only (their names can eat the chip's trigger words).
 */
function firstMonitoredGroup(
  groups: readonly Group[],
  contacts: readonly ContactSummary[],
): Group | null {
  const entries = nameEntries(
    groups.filter((group) => group.monitored),
    (group) => group.name,
    false,
  );
  const maskForms = maskingForms(groups, contacts);
  const usable = entries
    .filter((candidate) => {
      const prompt = `Summarize ${candidate.entity.name} today`;
      return (
        resolvesUnambiguously(candidate, prompt, entries) &&
        survivesMasking(prompt, maskForms, SUMMARY_CHIP_REQUIREMENTS)
      );
    })
    .map((candidate) => candidate.entity)
    .sort(byName);
  return usable[0] ?? null;
}

function isNamedContact(
  contact: ContactSummary,
): contact is ContactSummary & { name: string } {
  return contact.name !== null;
}

/**
 * A contact the membership prompt can answer for: it must have a display
 * name the parser can match, at least one group membership (otherwise the
 * reply is "not an active member"), it must be the unique longest match in
 * the prompt it would send, and the word `groups` must survive the masking
 * of every known name.
 *
 * Ambiguity is checked against EVERY named contact, including ones without
 * memberships: the parser receives the whole roster, so a group-less contact
 * can still tie with (or outrank) the candidate. Longest match wins, so the
 * usual "everyone is called Demo" roster still yields a chip for the person
 * whose full name is the longest match.
 */
function firstAnswerableContact(
  groups: readonly Group[],
  contacts: readonly ContactSummary[],
): ContactSummary | null {
  const entries = nameEntries(
    contacts.filter(isNamedContact),
    (contact) => contact.name,
    true,
  );
  const maskForms = maskingForms(groups, contacts);
  const usable = entries
    .filter((candidate) => candidate.entity.groups.length > 0)
    .filter((candidate) => {
      const prompt = `Which groups does ${candidate.entity.name} participate in?`;
      return (
        resolvesUnambiguously(candidate, prompt, entries) &&
        survivesMasking(prompt, maskForms, MEMBERSHIP_CHIP_REQUIREMENTS)
      );
    })
    .map((candidate) => candidate.entity)
    .sort(byName);
  return usable[0] ?? null;
}

/**
 * Builds the suggestion chips. Never invents a name: with no monitored
 * group and no usable contact the list is empty and the caller hides the
 * whole section.
 */
export function buildAssistantSuggestions(
  input: AssistantSuggestionInput,
): string[] {
  const suggestions: string[] = [];
  // A failed contacts request is still no contact chip, but the group chip
  // can only be checked against the names we actually know.
  const contacts = input.contacts ?? [];

  const group = firstMonitoredGroup(input.groups, contacts);
  if (group !== null) {
    suggestions.push(`Summarize ${group.name} today`);
  }

  const contact =
    input.contacts === null
      ? null
      : firstAnswerableContact(input.groups, contacts);
  if (contact !== null) {
    suggestions.push(`Which groups does ${contact.name} participate in?`);
  }

  return suggestions.slice(0, MAX_ASSISTANT_SUGGESTIONS);
}
