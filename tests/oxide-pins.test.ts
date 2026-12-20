import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import {
  manifestMismatches,
  manifestProvenanceDrift,
  manifestShaped,
  profileShaped,
  manifestUrlAllowed,
  OXIDE_MANIFEST_ORIGINS,
  OxidePinChecker,
  OxidePinMismatch,
  OxidePinUnverified,
  OXIDE_V6_MAINNET,
  PIN_CHECK_DEADLINE_MS,
  profileMismatches,
  profileProvenanceDrift,
  PROVENANCE_VALUE_MAX,
  reportableValue,
  type OxidePins,
} from "../src/oxide/pins.js";
import { READINESS_TIMEOUT_MS } from "../src/server.js";

/** The members these tests move; the fixtures are the files as published on 2026-12-20 (gitSha a0e3acd4, profile 0.34.0). */
interface Manifest {
  deployments: {
    deploymentId: string;
    gitSha: string;
    chainId: string;
    rollupVersion: string;
    pcr0: string;
    teeRegistry: string;
    certManager: string;
    enclaveUrl: string;
    bridges: {
      key: string;
      token: string;
      underlying: string;
      portal: string;
      portalCodeHash: string;
      l2Token: string;
      l2TokenImmutables: {
        portal: string;
        teeRegistry: string;
        name: string;
        symbol: string;
        decimals: number;
        maxNoteAmount: string;
      };
    }[];
  }[];
}
interface Profile {
  current: string;
  publishedAt: string;
  shared: { l1ChainId: string | number; rollupVersion: string };
  versions: Record<
    string,
    {
      gitSha: string;
      oxide: { expectedGitSha?: string; manifestUrl: string; portal: string };
      assets: { symbol: string; portal: string; expectedGitSha?: string }[];
    }
  >;
}

const read = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/oxide/${name}`, import.meta.url), "utf8"));
// Unchecked: the fixtures are the published files, which the pin checks under test validate.
const manifestFixture = () => read("releases.json") as Manifest;
const profileFixture = () => read("profile.json") as Profile;
const d0 = (m: Manifest) => m.deployments[0]!;
const b0 = (m: Manifest) => d0(m).bridges[0]!;
const cur = (p: Profile) => p.versions[p.current]!;

const OTHER_SHA = "ea3459dc835ebc6161a266147cfd45fc9daf09ab";
const OLD_MANIFEST_URL = "https://v6-prod.oxide.zk.money/v6/v6-prod/releases.json";

describe("Oxide pins", () => {
  it("the published manifest and profile match the pins, with no provenance drift", () => {
    expect(manifestMismatches(manifestFixture())).toEqual([]);
    expect(profileMismatches(profileFixture())).toEqual([]);
    expect(manifestProvenanceDrift(manifestFixture())).toEqual([]);
    expect(profileProvenanceDrift(profileFixture())).toEqual([]);
  });

  it("the pinned manifest location is itself on the allowlist", () => {
    expect(manifestUrlAllowed(OXIDE_V6_MAINNET.manifestUrl)).toBe(true);
    expect(OXIDE_MANIFEST_ORIGINS).toEqual(["https://cdn.zk.money", "https://v6-prod.oxide.zk.money"]);
  });

  // SECURITY fields: each one moving is a refusal (OX-6 stands for these).
  it.each([
    ["chainId", (m: Manifest) => (d0(m).chainId = "11155111")],
    ["rollupVersion", (m: Manifest) => (d0(m).rollupVersion = "1")],
    ["pcr0", (m: Manifest) => (d0(m).pcr0 = "00".repeat(48))],
    ["teeRegistry", (m: Manifest) => (d0(m).teeRegistry = "0x" + "11".repeat(20))],
    ["certManager", (m: Manifest) => (d0(m).certManager = "0x" + "11".repeat(20))],
    ["enclaveUrl", (m: Manifest) => (d0(m).enclaveUrl = "https://evil.example/rpc")],
    ["bridge.token", (m: Manifest) => (b0(m).token = "0x" + "11".repeat(20))],
    ["bridge.underlying", (m: Manifest) => (b0(m).underlying = "0x" + "11".repeat(20))],
    ["bridge.portal", (m: Manifest) => (b0(m).portal = "0x" + "11".repeat(20))],
    ["bridge.portalCodeHash", (m: Manifest) => (b0(m).portalCodeHash = "0x" + "11".repeat(32))],
    ["bridge.l2Token", (m: Manifest) => (b0(m).l2Token = "0x" + "11".repeat(32))],
    ["l2TokenImmutables.portal", (m: Manifest) => (b0(m).l2TokenImmutables.portal = "0x" + "11".repeat(20))],
    ["l2TokenImmutables.teeRegistry", (m: Manifest) => (b0(m).l2TokenImmutables.teeRegistry = "0x" + "11".repeat(20))],
    // What upstream readOxideTokenImmutables would have produced.
    ["l2TokenImmutables.name", (m: Manifest) => (b0(m).l2TokenImmutables.name = "Dai Stablecoin")],
    ["l2TokenImmutables.symbol", (m: Manifest) => (b0(m).l2TokenImmutables.symbol = "DAI")],
    ["l2TokenImmutables.decimals", (m: Manifest) => (b0(m).l2TokenImmutables.decimals = 6)],
    [
      "l2TokenImmutables.maxNoteAmount",
      (m: Manifest) => (b0(m).l2TokenImmutables.maxNoteAmount = "10000000000000000000000"),
    ],
  ])("refuses a manifest whose %s moved", (field, mutate) => {
    const manifest = manifestFixture();
    mutate(manifest);
    expect(manifestMismatches(manifest)).toEqual([field]);
  });

  it("refuses a manifest without the pinned deployment or bridge", () => {
    const manifest = manifestFixture();
    d0(manifest).deploymentId = "dep-v7";
    expect(manifestMismatches(manifest)).toEqual(["deployments[dep-v6]"]);
    expect(manifestMismatches({})).toEqual(["deployments"]);
    const noDai = manifestFixture();
    b0(noDai).key = "dai-old";
    expect(manifestMismatches(noDai)).toEqual(["bridges[dai]"]);
  });

  // PROVENANCE: gitSha drift is reported, never a mismatch.
  it("a manifest whose gitSha moved is drift, not a mismatch", () => {
    const manifest = manifestFixture();
    d0(manifest).gitSha = OTHER_SHA;
    expect(manifestMismatches(manifest)).toEqual([]);
    expect(manifestProvenanceDrift(manifest)).toEqual([
      { source: "manifest", field: "gitSha", pinned: OXIDE_V6_MAINNET.gitSha, live: OTHER_SHA },
    ]);
  });

  it.each([
    ["oxide.portal", (p: Profile) => (cur(p).oxide.portal = "0x" + "11".repeat(20))],
    ["assets[DAI].portal", (p: Profile) => (cur(p).assets[0]!.portal = "0x" + "11".repeat(20))],
    ["shared.rollupVersion", (p: Profile) => (p.shared.rollupVersion = "1")],
    ["shared.l1ChainId", (p: Profile) => (p.shared.l1ChainId = 11155111)],
  ])("refuses a profile whose %s moved", (field, mutate) => {
    const profile = profileFixture();
    mutate(profile);
    expect(profileMismatches(profile)).toEqual([field]);
  });

  it.each([
    "https://evil.example/releases.json",
    "http://cdn.zk.money/manifest/v6/v6-prod/releases.json",
    "https://cdn.zk.money.evil.example/manifest/v6/v6-prod/releases.json",
    "https://evil.zk.money/manifest/v6/v6-prod/releases.json",
    "https://user:pass@cdn.zk.money/manifest/v6/v6-prod/releases.json",
    "https://cdn.zk.money:8443/manifest/v6/v6-prod/releases.json",
    "not a url",
  ])("refuses a profile whose manifestUrl leaves the allowlist: %s", (url) => {
    const profile = profileFixture();
    cur(profile).oxide.manifestUrl = url;
    expect(profileMismatches(profile)).toEqual(["oxide.manifestUrl"]);
  });

  it("profile expectedGitSha and an allowlisted manifestUrl move are drift, not mismatches", () => {
    const profile = profileFixture();
    cur(profile).oxide.expectedGitSha = OTHER_SHA;
    cur(profile).assets[0]!.expectedGitSha = OTHER_SHA;
    cur(profile).oxide.manifestUrl = OLD_MANIFEST_URL;
    expect(profileMismatches(profile)).toEqual([]);
    expect(profileProvenanceDrift(profile)).toEqual([
      { source: "profile", field: "oxide.manifestUrl", pinned: OXIDE_V6_MAINNET.manifestUrl, live: OLD_MANIFEST_URL },
      { source: "profile", field: "oxide.expectedGitSha", pinned: OXIDE_V6_MAINNET.gitSha, live: OTHER_SHA },
      { source: "profile", field: "assets[DAI].expectedGitSha", pinned: OXIDE_V6_MAINNET.gitSha, live: OTHER_SHA },
    ]);
  });

  // Provenance never blocks (review of #103): any gitSha / expectedGitSha
  // value, including short, odd or missing, is shaped and reported as drift.
  it.each([
    ["short", "a0e3acd4"],
    ["odd", "not-a-sha"],
    ["missing", undefined],
  ])("a %s manifest gitSha is shaped and drift", (_case, value) => {
    const manifest = manifestFixture() as unknown as { deployments: Record<string, unknown>[] };
    if (value === undefined) delete manifest.deployments[0]!["gitSha"];
    else manifest.deployments[0]!["gitSha"] = value;
    expect(manifestShaped(manifest)).toBe(true);
    expect(manifestMismatches(manifest)).toEqual([]);
    expect(manifestProvenanceDrift(manifest)).toEqual([
      { source: "manifest", field: "gitSha", pinned: OXIDE_V6_MAINNET.gitSha, live: value ?? "(missing)" },
    ]);
  });

  it("a missing or short profile expectedGitSha is shaped and drift", () => {
    const profile = profileFixture();
    delete cur(profile).oxide.expectedGitSha;
    cur(profile).assets[0]!.expectedGitSha = "a0e3";
    expect(profileShaped(profile)).toBe(true);
    expect(profileMismatches(profile)).toEqual([]);
    expect(profileProvenanceDrift(profile).map((d) => [d.field, d.live])).toEqual([
      ["oxide.expectedGitSha", "(missing)"],
      ["assets[DAI].expectedGitSha", "a0e3"],
    ]);
  });

  it("compares manifestUrl normalized: host case and the default port are not drift", () => {
    for (const url of [
      "https://CDN.zk.money/manifest/v6/v6-prod/releases.json",
      "https://cdn.zk.money:443/manifest/v6/v6-prod/releases.json",
    ]) {
      const profile = profileFixture();
      cur(profile).oxide.manifestUrl = url;
      expect(profileMismatches(profile)).toEqual([]);
      expect(profileProvenanceDrift(profile)).toEqual([]);
    }
  });

  it("reports provenance values bounded and without control characters", () => {
    const long = `https://cdn.zk.money/manifest/${"a".repeat(1_000)}/releases.json`;
    const profile = profileFixture();
    cur(profile).oxide.manifestUrl = long;
    const [drift] = profileProvenanceDrift(profile);
    expect(drift!.live.length).toBe(PROVENANCE_VALUE_MAX);
    expect(drift!.live.endsWith("\u2026")).toBe(true);
    const manifest = manifestFixture();
    d0(manifest).gitSha = "abc\n[oxide] forged line\u0007\u2028";
    expect(manifestProvenanceDrift(manifest)[0]!.live).toBe("abc?[oxide] forged line??");
    expect(reportableValue({ sha: 1 })).toBe('{"sha":1}');
    expect(reportableValue("x".repeat(10_000))).toHaveLength(PROVENANCE_VALUE_MAX);
  });

  it("ignores profile fields that move with every wallet release", () => {
    const profile = profileFixture();
    cur(profile).gitSha = "0".repeat(40);
    profile.publishedAt = "2027-01-01T00:00:00Z";
    expect(profileMismatches(profile)).toEqual([]);
    expect(profileProvenanceDrift(profile)).toEqual([]);
  });

  describe("OxidePinChecker", () => {
    /** Serves the profile at its URL and the manifest at any other URL, recording every URL read. */
    const served = (overrides: { manifest?: unknown; profile?: unknown; status?: number } = {}) => {
      const calls: string[] = [];
      const fetch = async (url: string) => {
        calls.push(url);
        const body = url === OXIDE_V6_MAINNET.profileUrl ? (overrides.profile ?? profileFixture()) : (overrides.manifest ?? manifestFixture());
        return { ok: (overrides.status ?? 200) === 200, status: overrides.status ?? 200, json: async () => body };
      };
      return { fetch, calls };
    };
    const quiet = () => {
      const lines: string[] = [];
      return { warn: (line: string) => void lines.push(line), lines };
    };

    it("caches a success for its TTL and re-reads after", async () => {
      let t = 0;
      const { fetch, calls } = served();
      const checker = new OxidePinChecker({ fetch, now: () => t, ttlMs: 1000 });
      await expect(checker.assertPinned()).resolves.toEqual({ manifestUrl: OXIDE_V6_MAINNET.manifestUrl, drift: [] });
      await checker.assertPinned();
      expect(calls).toEqual([OXIDE_V6_MAINNET.profileUrl, OXIDE_V6_MAINNET.manifestUrl]);
      t = 1000;
      await checker.assertPinned();
      expect(calls).toHaveLength(4);
    });

    it("gitSha drift in the manifest and profile resolves with a warning, logged", async () => {
      const manifest = manifestFixture();
      d0(manifest).gitSha = OTHER_SHA;
      const profile = profileFixture();
      cur(profile).oxide.expectedGitSha = OTHER_SHA;
      cur(profile).assets[0]!.expectedGitSha = OTHER_SHA;
      const { fetch } = served({ manifest, profile });
      const log = quiet();
      const report = await new OxidePinChecker({ fetch, warn: log.warn }).assertPinned();
      expect(report.drift.map((d) => `${d.source}.${d.field}`)).toEqual([
        "manifest.gitSha",
        "profile.oxide.expectedGitSha",
        "profile.assets[DAI].expectedGitSha",
      ]);
      expect(log.lines).toHaveLength(1);
      expect(log.lines[0]).toMatch(/^\[oxide\] Provenance drift \(warning, not refusing/);
      expect(log.lines[0]).toContain(`manifest.gitSha pinned ${OXIDE_V6_MAINNET.gitSha} live "${OTHER_SHA}"`);
    });

    it("follows the profile's allowlisted manifestUrl and reports the move as drift", async () => {
      const profile = profileFixture();
      cur(profile).oxide.manifestUrl = OLD_MANIFEST_URL;
      const { fetch, calls } = served({ profile });
      const log = quiet();
      const report = await new OxidePinChecker({ fetch, warn: log.warn }).assertPinned();
      expect(calls).toEqual([OXIDE_V6_MAINNET.profileUrl, OLD_MANIFEST_URL]);
      expect(report).toEqual({
        manifestUrl: OLD_MANIFEST_URL,
        drift: [{ source: "profile", field: "oxide.manifestUrl", pinned: OXIDE_V6_MAINNET.manifestUrl, live: OLD_MANIFEST_URL }],
      });
      expect(log.lines).toHaveLength(1);
    });

    it("refuses a manifestUrl off the allowlist without fetching it", async () => {
      const profile = profileFixture();
      cur(profile).oxide.manifestUrl = "https://evil.example/releases.json";
      const { fetch, calls } = served({ profile });
      const checker = new OxidePinChecker({ fetch });
      await expect(checker.assertPinned()).rejects.toMatchObject({
        name: "OxidePinMismatch",
        source: "profile",
        fields: ["oxide.manifestUrl"],
      });
      expect(calls).toEqual([OXIDE_V6_MAINNET.profileUrl]);
    });

    it("refuses a security mismatch and never caches a failure", async () => {
      const manifest = manifestFixture();
      b0(manifest).portalCodeHash = "0x" + "00".repeat(32);
      const { fetch, calls } = served({ manifest });
      const checker = new OxidePinChecker({ fetch });
      await expect(checker.assertPinned()).rejects.toBeInstanceOf(OxidePinMismatch);
      await expect(checker.assertPinned()).rejects.toMatchObject({ source: "manifest", fields: ["bridge.portalCodeHash"] });
      expect(calls).toHaveLength(4);
    });

    it("a security mismatch refuses even when provenance drifted too", async () => {
      const manifest = manifestFixture();
      d0(manifest).gitSha = OTHER_SHA;
      d0(manifest).pcr0 = "00".repeat(48);
      const { fetch } = served({ manifest });
      await expect(new OxidePinChecker({ fetch }).assertPinned()).rejects.toMatchObject({
        source: "manifest",
        fields: ["pcr0"],
      });
    });

    it("passes redirect: \"error\" on every read", async () => {
      const inits: { redirect: string }[] = [];
      const fetch = async (url: string, init: { signal: AbortSignal; redirect: "error" }) => {
        inits.push(init);
        const body = url === OXIDE_V6_MAINNET.profileUrl ? profileFixture() : manifestFixture();
        return { ok: true, status: 200, json: async () => body };
      };
      await new OxidePinChecker({ fetch }).assertPinned();
      expect(inits.map((i) => i.redirect)).toEqual(["error", "error"]);
    });

    it("a 3xx answered without following is unverified", async () => {
      const { fetch } = served({ status: 302 });
      await expect(new OxidePinChecker({ fetch }).assertPinned()).rejects.toThrow(/answered HTTP 302/);
    });

    it("the default fetch refuses a redirect without following it", async () => {
      const hits: string[] = [];
      const server = createServer((req, res) => {
        hits.push(req.url ?? "");
        if (req.url === "/profile") {
          res.writeHead(302, { location: "/moved" }).end();
          return;
        }
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(profileFixture()));
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("server did not bind");
      try {
        // Only the profile URL is overridable to plain http; the manifest
        // location must be https on an allowlisted origin.
        const pins = { ...OXIDE_V6_MAINNET, profileUrl: `http://127.0.0.1:${address.port}/profile` } as unknown as OxidePins;
        await expect(new OxidePinChecker({ pins }).assertPinned()).rejects.toBeInstanceOf(OxidePinUnverified);
        expect(hits).toEqual(["/profile"]);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });

    it("both reads share one deadline, well under the readiness deadline", async () => {
      expect(PIN_CHECK_DEADLINE_MS).toBeLessThanOrEqual(READINESS_TIMEOUT_MS / 2);
      // Each read alone fits the deadline; the two together do not.
      const fetch = async (url: string) => {
        await new Promise((resolve) => setTimeout(resolve, 120));
        const body = url === OXIDE_V6_MAINNET.profileUrl ? profileFixture() : manifestFixture();
        return { ok: true, status: 200, json: async () => body };
      };
      const started = Date.now();
      await expect(new OxidePinChecker({ fetch, timeoutMs: 200 }).assertPinned()).rejects.toThrow(/deadline of 200 ms/);
      expect(Date.now() - started).toBeLessThan(1_000);
    });

    it("a fetch that hangs and ignores its signal still ends at the deadline", async () => {
      const fetch = () => new Promise<never>(() => {});
      await expect(new OxidePinChecker({ fetch, timeoutMs: 50 }).assertPinned()).rejects.toBeInstanceOf(OxidePinUnverified);
    });

    it("an unreadable file is unverified, not a mismatch", async () => {
      const { fetch } = served({ status: 503 });
      await expect(new OxidePinChecker({ fetch }).assertPinned()).rejects.toBeInstanceOf(OxidePinUnverified);
      const failing = new OxidePinChecker({ fetch: async () => Promise.reject(new Error("ECONNRESET")) });
      await expect(failing.assertPinned()).rejects.toBeInstanceOf(OxidePinUnverified);
    });

    it("a body that is not the file's shape is unverified, never a mismatch", async () => {
      // A mismatch refuses sends permanently, so only a file that describes
      // a deployment may say it moved: a CDN error object served as JSON, an
      // empty document, or a profile whose `current` names no version.
      const malformedManifest = manifestFixture() as unknown as { deployments: unknown[] };
      // The fixture is intentionally corrupted after its checked loader.
      const malformedDeployment = malformedManifest.deployments[0] as { bridges: unknown[] };
      malformedDeployment.bridges = [{ l2Token: OXIDE_V6_MAINNET.bridge.l2Token }];
      // The pinned bridge without its code hash (as published before a0e3acd4).
      const noCodeHash = manifestFixture();
      delete (b0(noCodeHash) as Partial<Manifest["deployments"][0]["bridges"][0]>).portalCodeHash;
      for (const manifest of [{}, { error: "upstream timeout" }, [], "ok", malformedManifest, noCodeHash]) {
        const { fetch } = served({ manifest });
        await expect(new OxidePinChecker({ fetch }).assertPinned()).rejects.toBeInstanceOf(OxidePinUnverified);
      }
      const halfPublished = profileFixture();
      halfPublished.current = "v999";
      const malformedProfile = profileFixture() as unknown as { current: string; shared: unknown; versions: Record<string, unknown> };
      malformedProfile.versions[malformedProfile.current] = { oxide: { portal: OXIDE_V6_MAINNET.bridge.portal } };
      const emptyAssets = profileFixture();
      cur(emptyAssets).assets = [];
      for (const profile of [{}, { shared: {}, versions: {} }, halfPublished, malformedProfile, emptyAssets]) {
        const { fetch } = served({ profile });
        await expect(new OxidePinChecker({ fetch }).assertPinned()).rejects.toBeInstanceOf(OxidePinUnverified);
      }
      // A well-formed manifest that no longer lists the pinned deployment IS a mismatch.
      const removed = manifestFixture();
      d0(removed).deploymentId = "dep-v7";
      const { fetch } = served({ manifest: removed });
      await expect(new OxidePinChecker({ fetch }).assertPinned()).rejects.toMatchObject({
        source: "manifest",
        fields: ["deployments[dep-v6]"],
      });
    });

    it("an older success cannot cache over a newer mismatch", async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let mismatch = false;
      let first = true;
      const fetch = async (url: string) => {
        const thisMismatch = mismatch;
        // Hold the older read's manifest response until the newer one failed.
        if (url !== OXIDE_V6_MAINNET.profileUrl && first) {
          first = false;
          await gate;
        }
        const manifest = manifestFixture();
        if (thisMismatch) d0(manifest).pcr0 = "00".repeat(48);
        return {
          ok: true,
          status: 200,
          json: async () => (url === OXIDE_V6_MAINNET.profileUrl ? profileFixture() : manifest),
        };
      };
      const checker = new OxidePinChecker({ fetch, ttlMs: 60_000 });
      const older = checker.assertPinned();
      // Let the older read reach its (held) manifest fetch.
      for (let i = 0; i < 10; i++) await Promise.resolve();
      mismatch = true;
      await expect(checker.assertPinned()).rejects.toBeInstanceOf(OxidePinMismatch);
      release();
      await expect(older).resolves.toMatchObject({ drift: [] });
      await expect(checker.assertPinned()).rejects.toBeInstanceOf(OxidePinMismatch);
    });
  });
});
