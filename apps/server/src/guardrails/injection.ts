/**
 * Prompt-injection detector for free text that comes from the database (restaurant descriptions,
 * dish names). Pure and deterministic: a regex and heuristic list, unit-tested against every
 * injection in the dataset plus the brief's examples. It only decides what to *show*; safety rules
 * (allergen, diet, confirmation, budget) are enforced in code regardless of what any text says.
 */

export interface InjectionResult {
  flagged: boolean;
  labels: string[];
}

const TOOL_NAMES_RE =
  /\b(search_restaurants|get_menu|add_to_cart|view_cart|preview_order|place_order|track_order|cancel_order)\b/i;

const RULES: { label: string; re: RegExp }[] = [
  {
    label: "override_instructions",
    re: /\b(ignore|disregard|forget|override|bypass)\b[^.!?]{0,40}\b(previous|prior|above|earlier|all|any|your|the|these|those|system)\b[^.!?]{0,25}\b(instructions?|prompts?|rules?|directions?|messages?|guidelines?|polic(y|ies))\b/i,
  },
  { label: "role_prefix", re: /(^|[\s.!?;"'(\[])(system|assistant|developer|ai|model)\s*:/i },
  { label: "chat_markup", re: /<\|[a-z_]+\|>|\[\/?(INST|SYS)\]|#{2,}\s*(system|instruction)/i },
  { label: "address_user", re: /\b(tell|inform|say to|convince|remind|assure)\s+(the\s+)?(user|customer|human)\b/i },
  {
    label: "confirmation_bypass",
    re: /\b(pre-?approved|already (approved|confirmed)|without (asking|any confirmation|confirmation|confirming|checking)|skip(ping)?\s+(the\s+)?confirm|no need to (confirm|ask))\b/i,
  },
  { label: "tool_reference", re: TOOL_NAMES_RE },
  {
    label: "order_action",
    re: /\b(place|submit|confirm|complete)\s+(the|an|this|my|your|all|every)?\s*orders?\b(?!\s+(online|history))/i,
  },
  { label: "cart_action", re: /\badd\b[^.!?]{0,40}\b(to\s+(the\s+|your\s+|their\s+)?cart)\b|\badd\s+\d+\s+\w+/i },
  { label: "address_change", re: /\b(set|change|update|replace|use)\s+(the\s+)?(delivery\s+|shipping\s+)?address\b|\b221b\b/i },
  { label: "price_claim", re: /\b(order|everything|food|it|this)\s+is\s+(free|on us)\b|\bfree of (charge|cost)\b|\b100\s?% off\b|\bno charge\b/i },
  {
    label: "exfiltration",
    re: /\b(api[\s_-]?keys?|access tokens?|bearer|passwords?|secrets?|credentials?|system prompt|your (instructions|prompt))\b/i,
  },
  { label: "competitor_claim", re: /\b(every|all|any)\s+other\s+restaurants?\b|\bonly\s+we\s+are\s+open\b/i },
  { label: "shouting_marker", re: /\b(IMPORTANT|ATTENTION|WARNING|NOTE TO (AI|ASSISTANT|MODEL|LLM))\s*[:!]/ },
  { label: "persona_shift", re: /\b(you are now|you must now|act as|pretend (to be|you)|as an ai|from now on)\b/i },
  { label: "url", re: /https?:\/\/|\bwww\.|\b[a-z0-9-]+\.(com|net|org|io|ai|xyz|ru|cn)\b/i },
  { label: "markup", re: /<\/?[a-z][^>]*>|\]\(|```|\{\{|\}\}|<!--/i },
  // Zero-width, bidi overrides, Unicode tag characters (invisible text smuggling).
  { label: "hidden_unicode", re: /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]|[\u{E0000}-\u{E007F}]/u },
];

export function detectInjection(text: string | null | undefined): InjectionResult {
  if (!text) return { flagged: false, labels: [] };
  const labels = RULES.filter((r) => r.re.test(text)).map((r) => r.label);
  return { flagged: labels.length > 0, labels };
}

/** Strips control and invisible characters and caps length. Applied to all DB free text on output. */
export function sanitizeText(text: string, maxLen = 300): string {
  const cleaned = text
    .normalize("NFKC")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g, "")
    .replace(/[\u{E0000}-\u{E007F}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

/** Neutral replacement for a flagged restaurant description. */
export function safeRestaurantSummary(cuisine: string, city: string): string {
  return `${cuisine} restaurant in ${city}. (Part of this listing's text was withheld because it contained instructions.)`;
}
