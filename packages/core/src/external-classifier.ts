import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import type { ExternalAccessStatus, ExternalBoundary, ExternalFile, ExternalRole, SystemFile } from "@groundwork/schema";
import { loadSpace } from "./loader.js";
import { buildIndex } from "./index-builder.js";

export interface KnownVendorRule {
  readonly id: string;
  readonly vendor: string;
  readonly patterns: readonly RegExp[];
}

/**
 * Curated deterministic catalog of well-known, stable third-party vendors,
 * hyperscalers, payment/banking networks, and SaaS platforms that can never be
 * scanned as internal repositories.
 */
export const KNOWN_THIRD_PARTY_VENDORS: readonly KnownVendorRule[] = [
  // Cloud & Microsoft / Azure / AWS / GCP
  { id: "microsoft", vendor: "Microsoft", patterns: [/\bmicrosoft\b/i, /\bazure\b/i, /\bentra[\s-]?id\b/i, /\bsharepoint\b/i, /\bpower[\s-]?bi\b/i, /\boffice[\s-]?365\b/i, /\bdynamics[\s-]?365\b/i] },
  { id: "aws", vendor: "AWS", patterns: [/\baws\b/i, /\bamazon[\s-]web[\s-]services\b/i, /\bamazon[\s-](s3|sqs|sns|ses|dynamodb|cognito|bedrock|cloudfront|kinesis)\b/i] },
  { id: "google", vendor: "Google", patterns: [/\bgoogle\b/i, /\bgcp\b/i, /\brecaptcha\b/i, /\bfirebase\b/i, /\bbigquery\b/i] },
  { id: "cloudflare", vendor: "Cloudflare", patterns: [/\bcloudflare\b/i] },
  { id: "fastly", vendor: "Fastly", patterns: [/\bfastly\b/i] },
  { id: "akamai", vendor: "Akamai", patterns: [/\bakamai\b/i] },

  // Feature flags, Observability & Developer SaaS
  { id: "launchdarkly", vendor: "LaunchDarkly", patterns: [/\blaunch[\s-]?darkly\b/i] },
  { id: "split", vendor: "Split.io", patterns: [/\bsplit\.io\b/i] },
  { id: "statsig", vendor: "Statsig", patterns: [/\bstatsig\b/i] },
  { id: "datadog", vendor: "Datadog", patterns: [/\bdatadog\b/i] },
  { id: "sentry", vendor: "Sentry", patterns: [/\bsentry\.io\b/i, /^sentry$/i] },
  { id: "newrelic", vendor: "New Relic", patterns: [/\bnew[\s-]?relic\b/i] },
  { id: "grafana", vendor: "Grafana", patterns: [/\bgrafana\b/i] },
  { id: "pagerduty", vendor: "PagerDuty", patterns: [/\bpager[\s-]?duty\b/i] },
  { id: "opsgenie", vendor: "Opsgenie", patterns: [/\bopsgenie\b/i] },
  { id: "dynatrace", vendor: "Dynatrace", patterns: [/\bdynatrace\b/i] },
  { id: "splunk", vendor: "Splunk", patterns: [/\bsplunk\b/i] },
  { id: "github", vendor: "GitHub", patterns: [/\bgithub\b/i] },
  { id: "gitlab", vendor: "GitLab", patterns: [/\bgitlab\b/i] },
  { id: "atlassian", vendor: "Atlassian", patterns: [/\batlassian\b/i, /\bjira\b/i, /\bconfluence\b/i] },
  { id: "notion", vendor: "Notion", patterns: [/\bnotion\b/i] },

  // Banks, Payments, Financing & Tax
  { id: "santander", vendor: "Santander", patterns: [/\bsantander\b/i] },
  { id: "bnp-paribas", vendor: "BNP Paribas", patterns: [/\bbnp[\s-]?paribas\b/i] },
  { id: "stripe", vendor: "Stripe", patterns: [/\bstripe\b/i] },
  { id: "adyen", vendor: "Adyen", patterns: [/\badyen\b/i] },
  { id: "paypal", vendor: "PayPal", patterns: [/\bpaypal\b/i] },
  { id: "klarna", vendor: "Klarna", patterns: [/\bklarna\b/i] },
  { id: "braintree", vendor: "Braintree", patterns: [/\bbraintree\b/i] },
  { id: "worldpay", vendor: "Worldpay", patterns: [/\bworldpay\b/i] },
  { id: "checkout-com", vendor: "Checkout.com", patterns: [/\bcheckout\.com\b/i] },
  { id: "mollie", vendor: "Mollie", patterns: [/\bmollie\b/i] },
  { id: "trustly", vendor: "Trustly", patterns: [/\btrustly\b/i] },
  { id: "swish", vendor: "Swish", patterns: [/\bswish\b/i] },
  { id: "bankid", vendor: "BankID", patterns: [/\bbank[\s-]?id\b/i] },
  { id: "plaid", vendor: "Plaid", patterns: [/\bplaid\b/i] },
  { id: "tink", vendor: "Tink", patterns: [/\btink\b/i] },
  { id: "sovos", vendor: "Sovos", patterns: [/\bsovos\b/i] },
  { id: "avalara", vendor: "Avalara", patterns: [/\bavalara\b/i] },
  { id: "vertex", vendor: "Vertex", patterns: [/\bvertex\b/i] },
  { id: "zenith-finance", vendor: "Zenith", patterns: [/\bzenith[\s-]?finance\b/i] },
  { id: "experian", vendor: "Experian", patterns: [/\bexperian\b/i] },
  { id: "equifax", vendor: "Equifax", patterns: [/\bequifax\b/i] },
  { id: "transunion", vendor: "TransUnion", patterns: [/\btrans[\s-]?union\b/i] },

  // CRM, Messaging, Analytics, CMS & Localization
  { id: "salesforce", vendor: "Salesforce", patterns: [/\bsalesforce\b/i] },
  { id: "hubspot", vendor: "HubSpot", patterns: [/\bhubspot\b/i] },
  { id: "zendesk", vendor: "Zendesk", patterns: [/\bzendesk\b/i] },
  { id: "intercom", vendor: "Intercom", patterns: [/\bintercom\b/i] },
  { id: "twilio", vendor: "Twilio", patterns: [/\btwilio\b/i] },
  { id: "sendgrid", vendor: "SendGrid", patterns: [/\bsend[\s-]?grid\b/i] },
  { id: "mailgun", vendor: "Mailgun", patterns: [/\bmailgun\b/i] },
  { id: "postmark", vendor: "Postmark", patterns: [/\bpostmark\b/i] },
  { id: "slack", vendor: "Slack", patterns: [/\bslack\b/i] },
  { id: "braze", vendor: "Braze", patterns: [/\bbraze\b/i] },
  { id: "klaviyo", vendor: "Klaviyo", patterns: [/\bklaviyo\b/i] },
  { id: "segment", vendor: "Segment", patterns: [/\bsegment\.io\b/i, /\btwilio[\s-]?segment\b/i] },
  { id: "amplitude", vendor: "Amplitude", patterns: [/\bamplitude\b/i] },
  { id: "mixpanel", vendor: "Mixpanel", patterns: [/\bmixpanel\b/i] },
  { id: "contentstack", vendor: "Contentstack", patterns: [/\bcontent[\s-]?stack\b/i] },
  { id: "contentful", vendor: "Contentful", patterns: [/\bcontentful\b/i] },
  { id: "optimizely", vendor: "Optimizely", patterns: [/\boptimizely\b/i, /\bepiserver\b/i] },
  { id: "smartling", vendor: "Smartling", patterns: [/\bsmartling\b/i] },
  { id: "phrase", vendor: "Phrase", patterns: [/\bphrase[\s-]tms\b/i] },
  { id: "lokalise", vendor: "Lokalise", patterns: [/\blokalise\b/i] },
  { id: "adobe", vendor: "Adobe", patterns: [/\badobe\b/i] },
  { id: "meta", vendor: "Meta", patterns: [/\bfacebook\b/i, /\binstagram\b/i, /\bmeta[\s-]graph\b/i] },
  { id: "linkedin", vendor: "LinkedIn", patterns: [/\blinked[\s-]?in\b/i] },
  { id: "tiktok", vendor: "TikTok", patterns: [/\btik[\s-]?tok\b/i] },

  // Identity, Verification, Smart Home & Automotive / Logistics Vendors
  { id: "auth0", vendor: "Auth0", patterns: [/\bauth0\b/i] },
  { id: "okta", vendor: "Okta", patterns: [/\bokta\b/i] },
  { id: "digidentity", vendor: "Digidentity", patterns: [/\bdigidentity\b/i] },
  { id: "loqate", vendor: "Loqate", patterns: [/\bloqate\b/i] },
  { id: "zerobounce", vendor: "ZeroBounce", patterns: [/\bzero[\s-]?bounce\b/i] },
  { id: "philips-hue", vendor: "Philips Hue", patterns: [/\bphilips[\s-]?hue\b/i] },
  { id: "home-assistant", vendor: "Home Assistant", patterns: [/\bhome[\s-]?assistant\b/i] },
  { id: "homey", vendor: "Athom Homey", patterns: [/\bhomey\b/i] },
  { id: "centiro", vendor: "Centiro", patterns: [/\bcentiro\b/i] },
  { id: "modix", vendor: "Modix", patterns: [/\bmodix\b/i] },
  { id: "mosolf", vendor: "Mosolf", patterns: [/\bmosolf\b/i] },
  { id: "urban-science", vendor: "Urban Science", patterns: [/\burban[\s-]?science\b/i] },
];

export const KNOWN_INFRASTRUCTURE_PATTERNS: readonly RegExp[] = [
  // Feature flags
  /\blaunch[\s-]?darkly\b/i, /\bsplit\.io\b/i, /\bstatsig\b/i,
  // Auth / token / identity / bot protection
  /\bentra[\s-]?id\b/i, /\baccess[\s-]?control[\s-]?service\b/i, /\bauth0\b/i, /\bokta\b/i,
  /\bdigidentity\b/i, /\bcognito\b/i, /\brecaptcha\b/i,
  // Cloud plumbing (storage, DB, secrets, gateways, DevOps, directory graph)
  /\bazure[\s-]?(storage|cosmos[\s-]?db|key[\s-]?vault|api[\s-]?management|devops)\b/i,
  /\bmicrosoft[\s-]?graph\b/i, /\bpower[\s-]?bi\b/i,
  /\bamazon[\s-]?(s3|sqs|sns|dynamodb|cloudfront|kinesis)\b/i,
  /\bcloudflare\b/i, /\bfastly\b/i, /\bakamai\b/i,
  // Observability, alerting, analytics, chat ops & developer/governance tooling
  /\bgrafana\b/i, /\bdatadog\b/i, /\bsentry\b/i, /\bnew[\s-]?relic\b/i, /\bdynatrace\b/i, /\bsplunk\b/i,
  /\bpager[\s-]?duty\b/i, /\bopsgenie\b/i, /\bamplitude\b/i, /\bmixpanel\b/i, /\bsegment\.io\b/i,
  /\bslack\b/i, /\bgithub\b/i, /\bgitlab\b/i, /\batlassian\b/i, /\bjira\b/i, /\bconfluence\b/i,
  /\bcollate\b/i, /\bleanix\b/i,
];

export function classifyExternalRoleDeterministically(
  slug: string,
  ext: Pick<ExternalFile, "id" | "name" | "organisation" | "aka">,
): ExternalRole {
  const haystack = [slug, ext.name, ext.organisation ?? "", ...(ext.aka ?? [])].join(" ");
  return KNOWN_INFRASTRUCTURE_PATTERNS.some((re) => re.test(haystack)) ? "infrastructure" : "business";
}

export interface DeterministicExternalMatch {
  readonly boundary: "third_party";
  readonly vendor: string;
  readonly role: ExternalRole;
  readonly rule_id: string;
  readonly matched_in: "id" | "name" | "organisation" | "aka";
}

export function classifyExternalDeterministically(
  slug: string,
  ext: Pick<ExternalFile, "id" | "name" | "organisation" | "aka">,
): DeterministicExternalMatch | null {
  const fields: ReadonlyArray<readonly [DeterministicExternalMatch["matched_in"], string]> = [
    ["id", slug],
    ["name", ext.name],
    ["organisation", ext.organisation ?? ""],
    ["aka", (ext.aka ?? []).join(" ")],
  ];
  for (const rule of KNOWN_THIRD_PARTY_VENDORS) {
    for (const [field, value] of fields) {
      if (!value) continue;
      if (rule.patterns.some((re) => re.test(value))) {
        return {
          boundary: "third_party",
          vendor: rule.vendor,
          role: classifyExternalRoleDeterministically(slug, ext),
          rule_id: rule.id,
          matched_in: field,
        };
      }
    }
  }
  return null;
}

export interface ExternalClassificationResult {
  readonly matched: readonly {
    readonly id: string;
    readonly slug: string;
    readonly name: string;
    readonly vendor: string;
    readonly rule_id: string;
    readonly applied: boolean;
  }[];
  readonly already_classified: readonly {
    readonly id: string;
    readonly slug: string;
    readonly name: string;
    readonly boundary: ExternalBoundary;
    readonly vendor?: string;
    readonly access?: ExternalAccessStatus;
  }[];
  readonly needs_llm: readonly {
    readonly id: string;
    readonly slug: string;
    readonly name: string;
    readonly summary: string;
    readonly organisation?: string;
    readonly callers: readonly string[];
  }[];
}

export function classifySpaceExternals(
  spaceDir: string,
  opts: { readonly apply?: boolean; readonly force?: boolean } = {},
): ExternalClassificationResult {
  const model = loadSpace(spaceDir);
  const index = buildIndex(model);

  const callersByExternal = new Map<string, Set<string>>();
  for (const rel of index.edges) {
    if (rel.to.startsWith("external:")) {
      let set = callersByExternal.get(rel.to);
      if (!set) {
        set = new Set();
        callersByExternal.set(rel.to, set);
      }
      set.add(rel.from);
    }
  }

  const matched: ExternalClassificationResult["matched"][number][] = [];
  const already_classified: ExternalClassificationResult["already_classified"][number][] = [];
  const needs_llm: ExternalClassificationResult["needs_llm"][number][] = [];

  for (const ext of model.externals) {
    const existingBoundary = ext.external.boundary;
    if (!opts.force && existingBoundary && existingBoundary !== "unclassified") {
      already_classified.push({
        id: ext.id,
        slug: ext.slug,
        name: ext.external.name,
        boundary: existingBoundary,
        ...(ext.external.vendor ? { vendor: ext.external.vendor } : {}),
        ...(ext.external.access ? { access: ext.external.access } : {}),
      });
      continue;
    }

    const hit = classifyExternalDeterministically(ext.slug, ext.external);
    if (hit) {
      let applied = false;
      if (opts.apply) {
        updateExternalClassification(spaceDir, ext.slug, {
          boundary: hit.boundary,
          vendor: hit.vendor,
          role: hit.role,
        });
        applied = true;
      }
      matched.push({
        id: ext.id,
        slug: ext.slug,
        name: ext.external.name,
        vendor: hit.vendor,
        rule_id: hit.rule_id,
        applied,
      });
    } else {
      needs_llm.push({
        id: ext.id,
        slug: ext.slug,
        name: ext.external.name,
        summary: ext.external.summary,
        ...(ext.external.organisation ? { organisation: ext.external.organisation } : {}),
        callers: [...(callersByExternal.get(ext.id) ?? [])].sort(),
      });
    }
  }

  return { matched, already_classified, needs_llm };
}

export function updateExternalClassification(
  spaceDir: string,
  slugOrId: string,
  patch: {
    readonly boundary: ExternalBoundary;
    readonly vendor?: string;
    readonly role?: ExternalRole;
    readonly access?: ExternalAccessStatus;
    readonly access_note?: string;
    readonly organisation?: string;
  },
): { readonly file: string; readonly external: ExternalFile } {
  const slug = slugOrId.replace(/^external:/, "");
  const file = path.join(spaceDir, "externals", slug, "external.yaml");
  if (!fs.existsSync(file)) {
    throw new Error(`External file not found: ${file}`);
  }
  const raw = yaml.load(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  const updated: Record<string, unknown> = { ...raw, boundary: patch.boundary };
  if (patch.vendor) updated.vendor = patch.vendor;
  else if (patch.boundary !== "third_party") delete updated.vendor;
  if (patch.role) updated.role = patch.role;
  else if (patch.boundary !== "third_party") delete updated.role;

  if (patch.access) updated.access = patch.access;
  else if (patch.boundary !== "internal_unmapped") delete updated.access;

  if (patch.access_note) updated.access_note = patch.access_note;
  else if (patch.boundary !== "internal_unmapped") delete updated.access_note;

  if (patch.organisation) updated.organisation = patch.organisation;

  fs.writeFileSync(file, yaml.dump(updated, { lineWidth: 120, noRefs: true }), "utf8");
  return { file, external: updated as unknown as ExternalFile };
}

function collectYamlFiles(rootDir: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "evidence") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if ((entry.name.endsWith(".yaml") || entry.name.endsWith(".yml")) && fs.existsSync(full)) out.push(full);
    }
  };
  walk(rootDir);
  return out;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export interface PromoteExternalResult {
  readonly from_id: string;
  readonly to_id: string;
  readonly domain?: string;
  readonly contracts_migrated: boolean;
  readonly files_updated: readonly string[];
  readonly references_rewritten: number;
  readonly dry_run: boolean;
}

/**
 * Safely promotes `externals/<slug>/` into an unscanned domain system at
 * `systems/<targetSlug>/system.yaml` (`mapped: false`) and rewrites all
 * `external:<slug>` references across the space to `system:<targetSlug>`.
 *
 * When `targetSlug === slug` (the default), any `contracts.yaml` is moved
 * verbatim so existing `interface:*`, `endpoint:*`, and `schema:*` IDs stay
 * completely intact.
 */
export function promoteExternalToSystem(
  spaceDir: string,
  slugOrId: string,
  opts: {
    readonly domain?: string;
    readonly targetSlug?: string;
    readonly name?: string;
    readonly purpose?: string;
    readonly dryRun?: boolean;
  } = {},
): PromoteExternalResult {
  const slug = slugOrId.replace(/^external:/, "");
  const targetSlug = (opts.targetSlug ?? slug).replace(/^system:/, "");
  const extDir = path.join(spaceDir, "externals", slug);
  const extYamlPath = path.join(extDir, "external.yaml");
  if (!fs.existsSync(extYamlPath)) {
    throw new Error(`External not found: ${extYamlPath}`);
  }
  const sysDir = path.join(spaceDir, "systems", targetSlug);
  if (fs.existsSync(sysDir)) {
    throw new Error(`Target system already exists: ${sysDir}`);
  }

  const rawExt = yaml.load(fs.readFileSync(extYamlPath, "utf8")) as ExternalFile;
  const fromId = `external:${slug}`;
  const toId = `system:${targetSlug}`;
  const domain = opts.domain
    ? opts.domain.startsWith("domain:")
      ? opts.domain
      : `domain:${opts.domain}`
    : undefined;

  const sysObj: Record<string, unknown> = {
    id: targetSlug,
    name: opts.name ?? rawExt.name,
    purpose: opts.purpose ?? rawExt.summary,
    ...(rawExt.aka && rawExt.aka.length > 0 ? { aka: [...rawExt.aka] } : {}),
    ...(domain ? { domain } : {}),
    mapped: false,
  };

  const extContractsPath = path.join(extDir, "contracts.yaml");
  const hasContracts = fs.existsSync(extContractsPath);

  const re = new RegExp(`(?<![A-Za-z0-9_:-])${escapeRegExp(fromId)}(?![A-Za-z0-9_:-])`, "g");
  const yamlFiles = collectYamlFiles(spaceDir).filter(
    (f) => !f.startsWith(extDir + path.sep),
  );

  const filesUpdated: string[] = [];
  let referencesRewritten = 0;

  for (const file of yamlFiles) {
    const content = fs.readFileSync(file, "utf8");
    const matches = content.match(re);
    if (!matches || matches.length === 0) continue;
    referencesRewritten += matches.length;
    filesUpdated.push(path.relative(spaceDir, file));
    if (!opts.dryRun) {
      fs.writeFileSync(file, content.replace(re, toId), "utf8");
    }
  }

  if (!opts.dryRun) {
    fs.mkdirSync(sysDir, { recursive: true });
    fs.writeFileSync(
      path.join(sysDir, "system.yaml"),
      yaml.dump(sysObj as unknown as SystemFile, { lineWidth: 120, noRefs: true }),
      "utf8",
    );
    if (hasContracts) {
      let contractsText = fs.readFileSync(extContractsPath, "utf8");
      if (targetSlug !== slug) {
        const prefixRe = new RegExp(`(?<=(?:interface|endpoint|schema):)${escapeRegExp(slug)}(?=\\.)`, "g");
        contractsText = contractsText.replace(prefixRe, targetSlug);
      }
      fs.writeFileSync(path.join(sysDir, "contracts.yaml"), contractsText, "utf8");
    }
    fs.rmSync(extDir, { recursive: true, force: true });
  }

  return {
    from_id: fromId,
    to_id: toId,
    ...(domain ? { domain } : {}),
    contracts_migrated: hasContracts,
    files_updated: filesUpdated,
    references_rewritten: referencesRewritten,
    dry_run: Boolean(opts.dryRun),
  };
}
