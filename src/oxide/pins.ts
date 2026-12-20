/**
 * The Oxide v6 mainnet deployment this sender is pinned to (xochi-fi/xochi#737),
 * and the checks that refuse to send when the live Oxide manifest or zk.money
 * profile no longer describes it.
 *
 * Two kinds of pin (v0.4.5, owner decision on Orca item 541, policy A; this
 * reverses OX-6 for `gitSha` and `manifestUrl` only):
 * - SECURITY fields decide where a send goes and who signs it: the L1 chain,
 *   rollup version, TeeRegistry, CertManager, enclave PCR0 and URL, the DAI
 *   bridge entry (token, underlying, portal, l2Token, the token immutables and
 *   `portalCodeHash`) and the profile's portal. Any of them moving is a new
 *   deployment, not drift to absorb: the sender refuses until an operator
 *   re-pins after review.
 * - PROVENANCE fields (`gitSha`, the profile's `expectedGitSha`, and
 *   `manifestUrl`) say which upstream build published the files. Upstream moves
 *   them about weekly without touching any security field (8 moves from
 *   2026-10-26 to 2026-12-17), so their drift is reported (a `/ready` warning
 *   and a log line), never refused. The manifest is read from the profile's
 *   `oxide.manifestUrl`, which must be on an allowlisted zk.money https origin
 *   (`OXIDE_MANIFEST_ORIGINS`); any other location is refused.
 *
 * Re-pin history: 2026-11-02 (manifest rev 2, gitSha 3d8e29dc, v0.4.0-v0.4.4);
 * 2026-12-20 (gitSha a0e3acd4, profile 0.34.0, manifest moved to cdn.zk.money
 * at profile 0.27.0). The 2026-12-20 re-pin changed only provenance: PCR0,
 * TeeRegistry, CertManager, enclaveUrl, rollupVersion, the DAI portal, l2Token,
 * the token immutables and the OXDAI class are the values pinned on
 * 2026-11-02. `portalCodeHash` was added then: the manifest has published it
 * since a0e3acd4, and it equals the DAI portal's `extcodehash` read on L1 on
 * 2026-12-20.
 */
export const OXIDE_V6_MAINNET = {
  /** Where the manifest is expected to live; the profile's URL is followed (allowlisted), drift is a warning. */
  manifestUrl: "https://cdn.zk.money/manifest/v6/v6-prod/releases.json",
  profileUrl: "https://cdn.zk.money/profiles/v6/current.json",
  deploymentId: "dep-v6",
  /**
   * Oxide deployment git sha; the profile names the same one as
   * `expectedGitSha`. Provenance only: drift is a warning, never a refusal.
   * Never part of the journal identity (`OXIDE_JOURNAL_DEPLOYMENT`).
   */
  gitSha: "a0e3acd4e376a2a52a46e2e65447e8de44cee413",
  l1ChainId: 1n,
  rollupVersion: 2070860440n,
  rollupAddress: "0xe37a2663cc9c119ba41572c40fab0bbb23a5402f",
  teeRegistry: "0x8b705c3519169f29850d156574ec377b686bd9cd",
  certManager: "0xe3dddf3d4b624f49b4ceb81807338cca14f5dd86",
  /** Raw 48-byte Nitro PCR0 of the approved enclave image. */
  pcr0: "4d28e5b10f51d67b1383f1cf738b567fe9e19efa6043d8470a5dad299d2e30c9e76e7493c0df7bb5e9c2cc2156348b73",
  /** keccak256(pcr0): `TeeRegistry.PCR0_HASH()`, immutable in the registry. */
  pcr0Hash: "0xf8c74ed4c30d08100cf653c802123b07a6880f3e2601e23d6bfd498d9db0423a",
  /** keccak256(AWS Nitro root G1 DER): `CertManager.ROOT_CA_CERT_HASH()`. */
  rootCaCertHash: "0x311d96fcd5c5e0ccf72ef548e2ea7d4c0cd53ad7c4cc49e67471aed41d61f185",
  enclaveUrl: "https://flt-v6.v6-prod.oxide.zk.money/rpc",
  bridge: {
    key: "dai",
    underlying: "0x6b175474e89094c44da98b954eedeac495271d0f",
    portal: "0xcb99c58fe81ae6b2cb4835e46f7b703745879042",
    /**
     * `extcodehash` of the portal: checked on L1 (`assertL1Pinned`) and against
     * the manifest's `bridges[dai].portalCodeHash`. The portal is not a proxy
     * (15,648 bytes of runtime code), so this pins its logic.
     */
    portalCodeHash: "0x04a5e57cdb0fd12322a1a4d8975ce74c8ec5400ccb1a8c51ac65ad455b446bef",
    l2Token: "0x11d2bed21a36289fd6f6a6af93a546b5be7115caf957f0f700f42d56e25fe0a3",
    /**
     * What the deployed token's address commits to. Never derive these from
     * the portal's underlying ERC-20 (upstream `readOxideTokenImmutables`): its
     * name is "Dai Stablecoin", the token's is "Oxide DAI".
     */
    l2TokenImmutables: {
      portal: "0xcb99c58fe81ae6b2cb4835e46f7b703745879042",
      teeRegistry: "0x8b705c3519169f29850d156574ec377b686bd9cd",
      name: "Oxide DAI",
      symbol: "OXDAI",
      decimals: 18,
      /** 5,166 DAI: the token refuses a larger note, and the portal a larger tx. */
      maxNoteAmount: 5_166_000_000_000_000_000_000n,
    },
  },
  /** Class of the deployed OXDAI instance (and of the OxideToken artifact the sender registers). */
  oxideTokenClassId: "0x27df40f914de0e4368b39b4d02821d42573dfe703502c3e7a44f5254345f3949",
} as const;

/**
 * The https origins the profile's `oxide.manifestUrl` may name: the zk.money
 * CDN (since profile 0.27.0) and the original v6-prod host (abandoned upstream
 * on 2026-11-25, kept so a move back is a warning, not an outage). A manifest
 * anywhere else is refused: whoever serves it would choose the enclave.
 */
export const OXIDE_MANIFEST_ORIGINS: readonly string[] = ["https://cdn.zk.money", "https://v6-prod.oxide.zk.money"];

/**
 * The deployment string the Oxide send journal was created under, and must
 * keep forever (`identity_deployment` in its meta). FROZEN: it is the v0.4.0
 * pin `deploymentId:gitSha` and is deliberately independent of re-pins, which
 * before v0.4.5 changed it and opened the mainnet journal disabled
 * (`account_mismatch`). Changing it needs a journal migration; never derive it
 * from `OXIDE_V6_MAINNET.gitSha`.
 *
 * Consequence: a re-pin that changes only the enclave image (PCR0) no longer
 * rotates the journal, where the gitSha-bound string did. That is acceptable
 * because the journal records OXDAI sends from one account of one token, not
 * enclave trust: PCR0, its registry hash and the attestation are verified
 * before every seal, whatever the journal says, and the spend window and
 * committed principal are the same token's either way. A new token still
 * rotates it: the journal identity also binds `token` (the pinned l2Token,
 * which commits to the portal and TeeRegistry), so an l2Token re-pin opens
 * the old journal disabled until an operator migrates or starts a new one.
 */
export const OXIDE_JOURNAL_DEPLOYMENT = "dep-v6:3d8e29dc359023012a91d75538ed757dc9add937";

export type OxidePins = typeof OXIDE_V6_MAINNET;

/** The live manifest or profile no longer describes the pinned deployment. */
export class OxidePinMismatch extends Error {
  constructor(
    readonly source: "manifest" | "profile",
    readonly fields: readonly string[],
  ) {
    super(`Oxide ${source} differs from the pinned v6 deployment: ${fields.join(", ")}`);
    this.name = "OxidePinMismatch";
  }
}

/** The manifest or profile could not be read; nothing is known about the deployment. */
export class OxidePinUnverified extends Error {
  constructor(detail: string, options?: { cause?: unknown }) {
    super(`Oxide pins unverified: ${detail}`, options);
    this.name = "OxidePinUnverified";
  }
}

/** One provenance field that differs from the pin: reported, never refused. */
export interface OxideProvenanceDrift {
  source: "manifest" | "profile";
  field: string;
  pinned: string;
  /** The published value (public data: a git sha or an allowlisted URL). */
  live: string;
}

type Json = Record<string, unknown>;

/** The longest published value `/ready` and the logs carry; anything longer is cut. */
export const PROVENANCE_VALUE_MAX = 256;

/**
 * A published value as `/ready` and the logs may carry it: control characters
 * replaced, at most `PROVENANCE_VALUE_MAX` characters, a missing value named.
 * The files come from allowlisted origins, but nothing about a provenance
 * value is otherwise checked any more.
 */
export function reportableValue(value: unknown): string {
  if (value === undefined) return "(missing)";
  const text = typeof value === "string" ? value : JSON.stringify(value) ?? String(value);
  const clean = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "?");
  return clean.length > PROVENANCE_VALUE_MAX ? `${clean.slice(0, PROVENANCE_VALUE_MAX - 1)}\u2026` : clean;
}

/** `new URL(url).href` (lowercase host, default port dropped), or undefined when it does not parse. */
function normalizedUrl(url: unknown): string | undefined {
  if (typeof url !== "string") return undefined;
  try {
    return new URL(url).href;
  } catch {
    return undefined;
  }
}

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Hex (with or without 0x) compared case-insensitively; everything else exactly, as strings. */
function same(actual: unknown, expected: string | number | bigint): boolean {
  if (typeof expected === "string" && /^(0x)?[0-9a-f]+$/i.test(expected)) {
    return typeof actual === "string" && actual.toLowerCase() === expected.toLowerCase();
  }
  return (typeof actual === "string" || typeof actual === "number") && String(actual) === String(expected);
}

/** The one `deployments[]` entry with the pinned id, or the field that says it is missing. */
function pinnedDeployment(manifest: unknown, pins: OxidePins): Json | string {
  if (!isObject(manifest) || !Array.isArray(manifest["deployments"])) return "deployments";
  const deployments = manifest["deployments"].filter(
    (d): d is Json => isObject(d) && d["deploymentId"] === pins.deploymentId,
  );
  return deployments.length === 1 ? deployments[0]! : `deployments[${pins.deploymentId}]`;
}

/**
 * The SECURITY fields of `releases.json`: those that decide where a send goes
 * and who signs it. Returns the names of every field that differs; empty
 * means pinned. `gitSha` is provenance (`manifestProvenanceDrift`), not here.
 */
export function manifestMismatches(manifest: unknown, pins: OxidePins = OXIDE_V6_MAINNET): string[] {
  const d = pinnedDeployment(manifest, pins);
  if (typeof d === "string") return [d];
  const out: string[] = [];
  const check = (name: string, actual: unknown, expected: string | number | bigint) => {
    if (!same(actual, expected)) out.push(name);
  };
  check("chainId", d["chainId"], pins.l1ChainId);
  check("rollupVersion", d["rollupVersion"], pins.rollupVersion);
  check("teeRegistry", d["teeRegistry"], pins.teeRegistry);
  check("certManager", d["certManager"], pins.certManager);
  check("pcr0", d["pcr0"], pins.pcr0);
  check("enclaveUrl", d["enclaveUrl"], pins.enclaveUrl);

  const bridges = Array.isArray(d["bridges"])
    ? d["bridges"].filter((b): b is Json => isObject(b) && b["key"] === pins.bridge.key)
    : [];
  if (bridges.length !== 1) return [...out, `bridges[${pins.bridge.key}]`];
  const b = bridges[0]!;
  check("bridge.token", b["token"], pins.bridge.underlying);
  check("bridge.underlying", b["underlying"], pins.bridge.underlying);
  check("bridge.portal", b["portal"], pins.bridge.portal);
  check("bridge.portalCodeHash", b["portalCodeHash"], pins.bridge.portalCodeHash);
  check("bridge.l2Token", b["l2Token"], pins.bridge.l2Token);
  const im = b["l2TokenImmutables"];
  if (!isObject(im)) return [...out, "bridge.l2TokenImmutables"];
  const expected = pins.bridge.l2TokenImmutables;
  check("l2TokenImmutables.portal", im["portal"], expected.portal);
  check("l2TokenImmutables.teeRegistry", im["teeRegistry"], expected.teeRegistry);
  check("l2TokenImmutables.name", im["name"], expected.name);
  check("l2TokenImmutables.symbol", im["symbol"], expected.symbol);
  check("l2TokenImmutables.decimals", im["decimals"], expected.decimals);
  check("l2TokenImmutables.maxNoteAmount", im["maxNoteAmount"], expected.maxNoteAmount);
  return out;
}

/**
 * The PROVENANCE fields of `releases.json` that differ from the pins (only
 * `gitSha`). Drift is reported, never refused; a manifest without the pinned
 * deployment is `manifestMismatches`' business, not drift.
 */
export function manifestProvenanceDrift(
  manifest: unknown,
  pins: OxidePins = OXIDE_V6_MAINNET,
): OxideProvenanceDrift[] {
  const d = pinnedDeployment(manifest, pins);
  if (typeof d === "string" || same(d["gitSha"], pins.gitSha)) return [];
  return [{ source: "manifest", field: "gitSha", pinned: pins.gitSha, live: reportableValue(d["gitSha"]) }];
}

/**
 * Whether `url` may serve the releases manifest: https on an
 * `OXIDE_MANIFEST_ORIGINS` origin (default port), with no credentials.
 */
export function manifestUrlAllowed(url: unknown, origins: readonly string[] = OXIDE_MANIFEST_ORIGINS): url is string {
  if (typeof url !== "string") return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return (
    parsed.protocol === "https:" &&
    parsed.username === "" &&
    parsed.password === "" &&
    origins.includes(parsed.origin)
  );
}

/** The current profile version, its `oxide` block and its single DAI asset, or the field that is missing. */
function currentVersion(profile: unknown): { oxide: Json; dai: Json | undefined } | string {
  if (!isObject(profile) || !isObject(profile["shared"]) || !isObject(profile["versions"])) return "profile";
  const current = profile["current"];
  const version = typeof current === "string" ? profile["versions"][current] : undefined;
  if (!isObject(version)) return "versions[current]";
  const oxide = version["oxide"];
  if (!isObject(oxide)) return "oxide";
  const assets = Array.isArray(version["assets"])
    ? version["assets"].filter((a): a is Json => isObject(a) && a["symbol"] === "DAI")
    : [];
  return { oxide, dai: assets.length === 1 ? assets[0]! : undefined };
}

/**
 * The SECURITY fields of the zk.money profile: the chain, the rollup, the
 * portal its wallet trusts, and a manifest location on an allowlisted origin
 * (`oxide.manifestUrl`, refused outside `OXIDE_MANIFEST_ORIGINS`). Its other
 * contents (wallet git sha, service URLs, contract classes) move with every
 * wallet release and decide nothing about this send; `expectedGitSha` and an
 * allowlisted but different `manifestUrl` are provenance
 * (`profileProvenanceDrift`).
 */
export function profileMismatches(
  profile: unknown,
  pins: OxidePins = OXIDE_V6_MAINNET,
  origins: readonly string[] = OXIDE_MANIFEST_ORIGINS,
): string[] {
  if (!isObject(profile) || !isObject(profile["shared"]) || !isObject(profile["versions"])) {
    return ["profile"];
  }
  const out: string[] = [];
  const check = (name: string, actual: unknown, expected: string | number | bigint) => {
    if (!same(actual, expected)) out.push(name);
  };
  check("shared.l1ChainId", profile["shared"]["l1ChainId"], pins.l1ChainId);
  check("shared.rollupVersion", profile["shared"]["rollupVersion"], pins.rollupVersion);
  const version = currentVersion(profile);
  if (typeof version === "string") return [...out, version];
  const { oxide, dai } = version;
  if (!manifestUrlAllowed(oxide["manifestUrl"], origins)) out.push("oxide.manifestUrl");
  check("oxide.portal", oxide["portal"], pins.bridge.portal);
  if (dai === undefined) return [...out, "assets[DAI]"];
  check("assets[DAI].portal", dai["portal"], pins.bridge.portal);
  return out;
}

/**
 * The PROVENANCE fields of the zk.money profile that differ from the pins:
 * `oxide.expectedGitSha`, `assets[DAI].expectedGitSha`, and an allowlisted
 * `oxide.manifestUrl` other than the pinned one. Reported, never refused.
 */
export function profileProvenanceDrift(
  profile: unknown,
  pins: OxidePins = OXIDE_V6_MAINNET,
): OxideProvenanceDrift[] {
  const version = currentVersion(profile);
  if (typeof version === "string") return [];
  const out: OxideProvenanceDrift[] = [];
  const check = (field: string, live: unknown, pinned: string) => {
    if (!same(live, pinned)) out.push({ source: "profile", field, pinned, live: reportableValue(live) });
  };
  // Compared normalized: `https://CDN.zk.money:443/...` is the pinned location.
  const liveUrl = normalizedUrl(version.oxide["manifestUrl"]);
  if (liveUrl !== normalizedUrl(pins.manifestUrl)) {
    out.push({
      source: "profile",
      field: "oxide.manifestUrl",
      pinned: pins.manifestUrl,
      live: reportableValue(liveUrl ?? version.oxide["manifestUrl"]),
    });
  }
  check("oxide.expectedGitSha", version.oxide["expectedGitSha"], pins.gitSha);
  if (version.dai !== undefined) check("assets[DAI].expectedGitSha", version.dai["expectedGitSha"], pins.gitSha);
  return out;
}

/** A scalar with the same wire shape as a pinned value, before its value is compared. */
function scalarShaped(actual: unknown, expected: string | number | bigint): boolean {
  if (typeof expected === "bigint" || typeof expected === "number") {
    return (typeof actual === "string" && /^(?:0|[1-9]\d*)$/.test(actual)) ||
      (typeof actual === "number" && Number.isSafeInteger(actual) && actual >= 0);
  }
  if (/^0x[0-9a-f]+$/i.test(expected)) {
    return typeof actual === "string" && new RegExp(`^0x[0-9a-f]{${expected.length - 2}}$`, "i").test(actual);
  }
  if (/^[0-9a-f]+$/i.test(expected)) {
    return typeof actual === "string" && new RegExp(`^[0-9a-f]{${expected.length}}$`, "i").test(actual);
  }
  if (expected.startsWith("https://")) {
    return typeof actual === "string" && actual.startsWith("https://");
  }
  return typeof actual === "string" && actual.length > 0;
}

function bridgeShaped(bridge: unknown, pins: OxidePins): bridge is Json {
  if (!isObject(bridge) || typeof bridge["key"] !== "string") return false;
  for (const [actual, expected] of [
    [bridge["token"], pins.bridge.underlying],
    [bridge["underlying"], pins.bridge.underlying],
    [bridge["portal"], pins.bridge.portal],
    [bridge["l2Token"], pins.bridge.l2Token],
  ] as const) {
    if (!scalarShaped(actual, expected)) return false;
  }
  // Only the pinned bridge must publish a code hash; other bridges are not this sender's.
  if (bridge["key"] === pins.bridge.key && !scalarShaped(bridge["portalCodeHash"], pins.bridge.portalCodeHash)) {
    return false;
  }
  const im = bridge["l2TokenImmutables"];
  if (!isObject(im)) return false;
  const expected = pins.bridge.l2TokenImmutables;
  return (
    scalarShaped(im["portal"], expected.portal) &&
    scalarShaped(im["teeRegistry"], expected.teeRegistry) &&
    scalarShaped(im["name"], expected.name) &&
    scalarShaped(im["symbol"], expected.symbol) &&
    scalarShaped(im["decimals"], expected.decimals) &&
    scalarShaped(im["maxNoteAmount"], expected.maxNoteAmount)
  );
}

function deploymentShaped(deployment: unknown, pins: OxidePins): deployment is Json {
  if (!isObject(deployment) || typeof deployment["deploymentId"] !== "string") return false;
  // `gitSha` is provenance: any value, or none, is a warning, never unverified.
  for (const [actual, expected] of [
    [deployment["chainId"], pins.l1ChainId],
    [deployment["rollupVersion"], pins.rollupVersion],
    [deployment["teeRegistry"], pins.teeRegistry],
    [deployment["certManager"], pins.certManager],
    [deployment["pcr0"], pins.pcr0],
    [deployment["enclaveUrl"], pins.enclaveUrl],
  ] as const) {
    if (!scalarShaped(actual, expected)) return false;
  }
  return Array.isArray(deployment["bridges"]) && deployment["bridges"].length > 0 &&
    deployment["bridges"].every((bridge) => bridgeShaped(bridge, pins));
}

/** A complete releases manifest. Missing or malformed nested fields are unverified, never "moved". */
export function manifestShaped(manifest: unknown, pins: OxidePins = OXIDE_V6_MAINNET): boolean {
  return (
    isObject(manifest) &&
    Array.isArray(manifest["deployments"]) &&
    manifest["deployments"].length > 0 &&
    manifest["deployments"].every((deployment) => deploymentShaped(deployment, pins))
  );
}

/** A complete current wallet profile. Missing nested pin fields are unverified, never "moved". */
export function profileShaped(profile: unknown, pins: OxidePins = OXIDE_V6_MAINNET): boolean {
  if (!isObject(profile) || !isObject(profile["shared"]) || !isObject(profile["versions"])) return false;
  if (
    !scalarShaped(profile["shared"]["l1ChainId"], pins.l1ChainId) ||
    !scalarShaped(profile["shared"]["rollupVersion"], pins.rollupVersion)
  ) return false;
  const current = profile["current"];
  const version = typeof current === "string" ? profile["versions"][current] : undefined;
  if (
    !isObject(version) ||
    !isObject(version["oxide"]) ||
    !Array.isArray(version["assets"]) ||
    version["assets"].length === 0
  ) return false;
  const oxide = version["oxide"];
  if (
    // Any non-empty location is shaped: one off the allowlist (even plain http)
    // is a refusal (`profileMismatches`), never merely unverified.
    typeof oxide["manifestUrl"] !== "string" ||
    oxide["manifestUrl"].length === 0 ||
    !scalarShaped(oxide["portal"], pins.bridge.portal)
  ) return false;
  // `expectedGitSha` (here and per asset) is provenance: any value, or none,
  // is a warning, never unverified.
  return version["assets"].every(
    (asset) =>
      isObject(asset) &&
      typeof asset["symbol"] === "string" &&
      scalarShaped(asset["portal"], pins.bridge.portal),
  );
}

export interface PinCheckerOptions {
  /**
   * Always called with `redirect: "error"`: a redirect, even within an
   * allowlisted origin, is never followed (the check would otherwise read a
   * location the allowlist never saw).
   */
  fetch?: (
    url: string,
    init: { signal: AbortSignal; redirect: "error" },
  ) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
  now?: () => number;
  /** How long one successful check is trusted. */
  ttlMs?: number;
  /** One deadline for the profile AND manifest reads together (`PIN_CHECK_DEADLINE_MS`). */
  timeoutMs?: number;
  pins?: OxidePins;
  /** `OXIDE_MANIFEST_ORIGINS` unless a test narrows it. */
  manifestOrigins?: readonly string[];
  /** Where provenance drift is logged (`console.warn`). */
  warn?: (line: string) => void;
}

/** What a check that did not refuse found: empty `drift` means every provenance field is the pinned one. */
export interface OxidePinReport {
  /** The manifest location followed (the profile's `oxide.manifestUrl`, allowlisted). */
  manifestUrl: string;
  drift: OxideProvenanceDrift[];
}

export const PIN_CHECK_TTL_MS = 5 * 60_000;
/**
 * One deadline for both reads of a check (profile, then manifest, bodies
 * included). Well under the server's 20 s readiness deadline
 * (`READINESS_TIMEOUT_MS`), so a hung zk.money host gives `/ready` a
 * structured `oxide_pins_unknown`, never `readiness_observation_failed`.
 */
export const PIN_CHECK_DEADLINE_MS = 8_000;

/**
 * Reads the profile, then the manifest at the profile's (allowlisted)
 * `oxide.manifestUrl`, and refuses unless both describe the pinned
 * deployment's SECURITY fields. Provenance drift (`gitSha`, `expectedGitSha`,
 * `manifestUrl`) is returned and logged, never thrown. A success is trusted
 * for `ttlMs`; a failure is never cached, so the next attempt reads again.
 */
export class OxidePinChecker {
  private verified: { at: number; report: OxidePinReport } | undefined;
  private readonly fetchImpl: NonNullable<PinCheckerOptions["fetch"]>;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly timeoutMs: number;
  private readonly pins: OxidePins;
  private readonly origins: readonly string[];
  private readonly warn: (line: string) => void;
  /** Only the newest-started read may populate the success cache. */
  private generation = 0;

  constructor(options: PinCheckerOptions = {}) {
    this.fetchImpl = options.fetch ?? ((url, init) => fetch(url, { signal: init.signal, redirect: init.redirect }));
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? PIN_CHECK_TTL_MS;
    this.timeoutMs = options.timeoutMs ?? PIN_CHECK_DEADLINE_MS;
    this.pins = options.pins ?? OXIDE_V6_MAINNET;
    this.origins = options.manifestOrigins ?? OXIDE_MANIFEST_ORIGINS;
    this.warn = options.warn ?? ((line) => console.warn(line));
  }

  /**
   * Throws `OxidePinMismatch` or `OxidePinUnverified`; returns the provenance
   * report once every security field matches.
   * A body that is not even the file's shape (a CDN error page served as JSON,
   * a half-published profile whose `current` names no version) is UNVERIFIED,
   * never a mismatch: a mismatch is permanent for the sends it refuses, and
   * only a file that describes a deployment can say the deployment moved.
   */
  async assertPinned(): Promise<OxidePinReport> {
    const at = this.now();
    if (this.verified !== undefined && at - this.verified.at < this.ttlMs) return this.verified.report;
    this.verified = undefined;
    const generation = ++this.generation;
    const deadline = new PinDeadline(this.timeoutMs);
    try {
      return await this.check(at, generation, deadline);
    } finally {
      deadline.clear();
    }
  }

  private async check(at: number, generation: number, deadline: PinDeadline): Promise<OxidePinReport> {
    const profile = await this.read(this.pins.profileUrl, deadline);
    if (!profileShaped(profile, this.pins)) {
      throw new OxidePinUnverified(`${this.pins.profileUrl}: not a complete wallet profile`);
    }
    // Includes a manifest location off the allowlist: nothing is fetched from it.
    const profileOff = profileMismatches(profile, this.pins, this.origins);
    if (profileOff.length > 0) throw new OxidePinMismatch("profile", profileOff);
    const version = currentVersion(profile);
    // profileShaped/profileMismatches guarantee both; narrowed for the compiler.
    if (typeof version === "string" || !manifestUrlAllowed(version.oxide["manifestUrl"], this.origins)) {
      throw new OxidePinUnverified(`${this.pins.profileUrl}: no manifest location`);
    }
    // The parsed form: what fetch requests, with any tab or newline already stripped.
    const manifestUrl = new URL(version.oxide["manifestUrl"]).href;
    const manifest = await this.read(manifestUrl, deadline);
    if (!manifestShaped(manifest, this.pins)) {
      throw new OxidePinUnverified(`${reportableValue(manifestUrl)}: not a complete releases manifest`);
    }
    const manifestOff = manifestMismatches(manifest, this.pins);
    if (manifestOff.length > 0) throw new OxidePinMismatch("manifest", manifestOff);

    const drift = [...manifestProvenanceDrift(manifest, this.pins), ...profileProvenanceDrift(profile, this.pins)];
    if (drift.length > 0) {
      this.warn(
        `[oxide] Provenance drift (warning, not refusing; security fields pinned): ${drift
          .map((d) => `${d.source}.${d.field} pinned ${d.pinned} live ${JSON.stringify(d.live)}`)
          .join("; ")}`,
      );
    }
    const report = { manifestUrl: reportableValue(manifestUrl), drift };
    if (generation === this.generation) this.verified = { at, report };
    return report;
  }

  /** One read, raced against the check's shared deadline (a fetch that ignores its signal still ends). */
  private async read(url: string, deadline: PinDeadline): Promise<unknown> {
    try {
      return await deadline.race(
        (async () => {
          const response = await this.fetchImpl(url, { signal: deadline.signal, redirect: "error" });
          // `ok` is 2xx only: a 3xx answered without following (manual mode) is unverified too.
          if (!response.ok) throw new OxidePinUnverified(`${reportableValue(url)} answered HTTP ${response.status}`);
          return await response.json();
        })(),
      );
    } catch (cause) {
      if (cause instanceof OxidePinUnverified) throw cause;
      throw new OxidePinUnverified(`${reportableValue(url)}: ${(cause as Error).message ?? String(cause)}`, { cause });
    }
  }
}

/** The single deadline both reads of one check share. */
class PinDeadline {
  private readonly controller = new AbortController();
  private readonly timer: ReturnType<typeof setTimeout>;
  private readonly expired: Promise<never>;

  constructor(ms: number) {
    let fire!: (cause: Error) => void;
    this.expired = new Promise<never>((_, reject) => {
      fire = reject;
    });
    // Never an unhandled rejection when no read is waiting on it.
    this.expired.catch(() => undefined);
    this.timer = setTimeout(() => {
      const cause = new Error(`pin check deadline of ${ms} ms passed`);
      this.controller.abort(cause);
      fire(cause);
    }, ms);
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  race<T>(work: Promise<T>): Promise<T> {
    // A read that settles after the deadline must not surface as unhandled.
    work.catch(() => undefined);
    return Promise.race([work, this.expired]);
  }

  clear(): void {
    clearTimeout(this.timer);
  }
}
