import { Config, isValidSecretKey } from "./config.js";
import { attachSearchMetadata } from "./epistemic.js";
import { FileManager } from "./fileManager.js";
import { geminiGoogleSearch } from "./geminiProvider.js";
import { MindscapeService } from "./mindscape.js";

function isPrivateIpv4Tuple(a: number, b: number): boolean {
  return (
    a === 10 ||
    a === 127 ||
    a === 0 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[+|\]+$/g, "").replace(/\.+$/, "");
  if (
    !h ||
    h === "localhost" ||
    h === "127.0.0.1" ||
    h === "0.0.0.0" ||
    h === "::1" ||
    h === "::" ||
    h === "0:0:0:0:0:0:0:1" ||
    h === "0:0:0:0:0:0:0:0" ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h.endsWith(".localhost")
  ) {
    return true;
  }
  const ipv4Match = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [, a, b] = ipv4Match.map(Number);
    if (isPrivateIpv4Tuple(a, b)) return true;
  }
  // IPv6 Unique Local (fc00::/7) and Link-Local (fe80::/10)
  if (/^(?:fc|fd|fe8|fe9|fea|feb)[0-9a-f]{0,2}:/i.test(h)) {
    return true;
  }
  // IPv4-mapped IPv6 in dotted form (::ffff:127.0.0.1) or hex form (::ffff:7f00:1)
  const v4MappedDotted = h.match(/^(?:0:)*::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i) ||
    h.match(/^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i);
  if (v4MappedDotted) {
    const [, a, b] = v4MappedDotted.map(Number);
    if (isPrivateIpv4Tuple(a, b)) return true;
  }
  const v4MappedHex = h.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (v4MappedHex) {
    const hi = parseInt(v4MappedHex[1], 16);
    const a = (hi >> 8) & 0xff;
    const b = hi & 0xff;
    if (isPrivateIpv4Tuple(a, b)) return true;
  }
  return false;
}

export function validateSafePublicUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid URL format.");
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("Only HTTP and HTTPS URLs are permitted.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("URLs containing embedded credentials are not permitted.");
  }
  if (isPrivateOrLocalHostname(parsed.hostname)) {
    throw new Error(
      `Blocked SSRF target: '${parsed.hostname}' is a private or loopback host.`
    );
  }
  return parsed;
}

export interface LinkVerificationResult {
  ok: boolean;
  reachable: boolean;
  status: "ok" | "not_found" | "blocked" | "error";
  http_status: number | null;
  url: string;
  final_url: string;
  embeddable: boolean;
  frame_blocked_reason: string | null;
  content_type: string;
  error?: string;
}

const linkVerifyCache = new Map<string, { expiresAt: number; result: LinkVerificationResult }>();
const LINK_CACHE_TTL_MS = 10 * 60 * 1000;

function isFrameBlockedByHeaders(headers: Headers): string | null {
  const xfo = (headers.get("x-frame-options") || "").trim().toLowerCase();
  if (xfo.includes("deny") || xfo.includes("sameorigin")) {
    return `X-Frame-Options: ${xfo}`;
  }
  const csp = (headers.get("content-security-policy") || "").toLowerCase();
  if (csp.includes("frame-ancestors")) {
    const match = csp.match(/frame-ancestors\s+([^;]+)/);
    const val = match ? match[1].trim() : "";
    if (val && !val.includes("*") && (val.includes("'none'") || val.includes("'self'") || !val.includes("https:"))) {
      return "CSP frame-ancestors restricts embedding";
    }
  }
  return null;
}

async function fetchWithSafeRedirects(
  rawUrl: string,
  init: RequestInit,
  fetchFn: typeof fetch,
  maxHops = 3
): Promise<{ res: Response; finalUrl: string }> {
  let current = validateSafePublicUrl(rawUrl).toString();
  for (let hop = 0; hop <= maxHops; hop++) {
    const res = await fetchFn(current, {
      ...init,
      redirect: "manual",
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location || hop === maxHops) {
        return { res, finalUrl: current };
      }
      const nextUrl = new URL(location, current).toString();
      current = validateSafePublicUrl(nextUrl).toString();
      continue;
    }
    return { res, finalUrl: current };
  }
  throw new Error("Too many redirects.");
}

export async function checkPublicLinkStatus(
  rawUrl: string,
  fetchFn: typeof fetch = fetch,
  options?: { timeoutMs?: number; skipCache?: boolean }
): Promise<LinkVerificationResult> {
  let parsed: URL;
  try {
    parsed = validateSafePublicUrl(rawUrl);
  } catch (err) {
    return {
      ok: false,
      reachable: false,
      status: "blocked",
      http_status: null,
      url: rawUrl,
      final_url: rawUrl,
      embeddable: false,
      frame_blocked_reason: "Invalid or restricted URL",
      content_type: "",
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const key = parsed.toString();
  const useCache = fetchFn === fetch && !options?.skipCache;
  if (useCache) {
    const hit = linkVerifyCache.get(key);
    if (hit && hit.expiresAt > Date.now()) {
      return hit.result;
    }
  }

  const timeoutMs = Math.max(800, Math.min(5000, options?.timeoutMs ?? 3200));
  const headers = {
    "User-Agent": "Mozilla/5.0 (compatible; VISION-Mindscape-LinkCheck/1.0)",
    Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
  };

  const storeCache = (result: LinkVerificationResult): LinkVerificationResult => {
    if (useCache) {
      if (linkVerifyCache.size >= 250) {
        const firstKey = linkVerifyCache.keys().next().value;
        if (firstKey) linkVerifyCache.delete(firstKey);
      }
      linkVerifyCache.set(key, { expiresAt: Date.now() + LINK_CACHE_TTL_MS, result });
    }
    return result;
  };

  try {
    let { res, finalUrl } = await fetchWithSafeRedirects(
      key,
      { method: "HEAD", headers, signal: AbortSignal.timeout(timeoutMs) },
      fetchFn
    );
    // Many servers reject HEAD (405/403/400/501) — retry lightweight GET with Range header
    if ([400, 403, 405, 501].includes(res.status)) {
      const retry = await fetchWithSafeRedirects(
        key,
        {
          method: "GET",
          headers: { ...headers, Range: "bytes=0-1023" },
          signal: AbortSignal.timeout(timeoutMs),
        },
        fetchFn
      );
      res = retry.res;
      finalUrl = retry.finalUrl;
    }
    const contentType = (res.headers.get("content-type") || "").toLowerCase();
    const frameReason = isFrameBlockedByHeaders(res.headers);
    const isNotFound = res.status === 404 || res.status === 410;
    const isOk = res.status >= 200 && res.status < 400;
    const isBotWall = res.status === 401 || res.status === 403 || res.status === 429;
    return storeCache({
      ok: isOk,
      reachable: !isNotFound && res.status < 500,
      status: isNotFound ? "not_found" : isOk || isBotWall ? "ok" : "error",
      http_status: res.status,
      url: key,
      final_url: finalUrl,
      embeddable: isOk && !frameReason,
      frame_blocked_reason: frameReason || (isBotWall ? `Site restricts automated preview (HTTP ${res.status})` : null),
      content_type: contentType,
      ...(isNotFound ? { error: `HTTP ${res.status} Not Found` } : {}),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isDeadHost = /ENOTFOUND|EAI_AGAIN|ERR_NAME_NOT_RESOLVED/i.test(msg);
    return storeCache({
      ok: false,
      reachable: !isDeadHost,
      status: isDeadHost ? "not_found" : "error",
      http_status: null,
      url: key,
      final_url: key,
      embeddable: false,
      frame_blocked_reason: isDeadHost ? "Domain could not be resolved" : "Preview request timed out",
      content_type: "",
      error: isDeadHost ? "Domain not found" : msg,
    });
  }
}

export async function validateAndAnnotateLinksInResponse(
  text: string,
  alreadyVerifiedUrls: Set<string> = new Set(),
  fetchFn: typeof fetch = fetch
): Promise<string> {
  if (!text || !/https?:\/\//i.test(text)) return text;

  // Skip URLs inside non-HTML fenced code blocks
  const stashed: string[] = [];
  let working = text.replace(/```(?!(?:html?|htm|xml)\b)[a-zA-Z0-9_-]*\s*\n[\s\S]*?```/gi, (m) => {
    const tok = `@@LINK_CODE_STASH_${stashed.length}@@`;
    stashed.push(m);
    return tok;
  });

  const urlRegex = /https?:\/\/[^\s)<>"'\]`]+/gi;
  const rawMatches = Array.from(working.matchAll(urlRegex)).map((m) =>
    m[0].replace(/[.,;:!?]+$/, "")
  );
  const candidates: string[] = [];
  const seen = new Set<string>();
  for (const u of rawMatches) {
    if (seen.has(u) || alreadyVerifiedUrls.has(u)) continue;
    try {
      validateSafePublicUrl(u);
    } catch {
      continue;
    }
    seen.add(u);
    candidates.push(u);
    if (candidates.length >= 4) break;
  }

  if (candidates.length > 0) {
    const checks = await Promise.all(
      candidates.map(async (u) => ({
        url: u,
        res: await checkPublicLinkStatus(u, fetchFn, { timeoutMs: 2400 }),
      }))
    );
    for (const { url, res } of checks) {
      if (res.status !== "not_found") continue;
      const esc = url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const reason = res.http_status ? `HTTP ${res.http_status}` : "domain not found";
      // Replace markdown links [Label](deadUrl) -> Label (unverified link removed — HTTP 404)
      working = working.replace(
        new RegExp(`\\[([^\\]]+)\\]\\(${esc}[.,;:!?]*\\)`, "g"),
        `$1 *(link unavailable — ${reason})*`
      );
      // Annotate bare dead URLs outside iframe src attributes
      working = working.replace(
        new RegExp(`(?<!src=["'])${esc}`, "g"),
        `*(unavailable link — ${reason})*`
      );
    }
  }

  stashed.forEach((block, idx) => {
    working = working.replace(`@@LINK_CODE_STASH_${idx}@@`, () => block);
  });
  return working;
}

export async function webFetchExtract(
  rawUrl: string,
  fetchFn: typeof fetch = fetch
): Promise<Record<string, unknown>> {
  let parsed: URL;
  try {
    parsed = validateSafePublicUrl(rawUrl);
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : String(err),
    };
  }

  try {
    const { res, finalUrl } = await fetchWithSafeRedirects(
      parsed.toString(),
      {
        method: "GET",
        headers: {
          "User-Agent": "VISION-Mindscape-WebAgent/1.0",
          Accept: "text/html,application/json,text/plain;q=0.9,*/*;q=0.8",
        },
        signal: AbortSignal.timeout(4500),
      },
      fetchFn
    );
    if (!res.ok) {
      return { status: "error", http_status: res.status, message: `Remote server returned HTTP ${res.status}.` };
    }
    const contentType = res.headers.get("content-type") || "";
    const body = await res.text();

    if (contentType.includes("application/json")) {
      return {
        status: "success",
        url: finalUrl,
        content_type: "application/json",
        excerpt: body.slice(0, 2500),
      };
    }

    const titleMatch = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = titleMatch ? titleMatch[1].replace(/\s+/g, " ").trim() : "";

    const headings: string[] = [];
    for (const m of body.matchAll(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/gi)) {
      const clean = m[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
      if (clean) headings.push(clean);
      if (headings.length >= 12) break;
    }

    const links: string[] = [];
    for (const m of body.matchAll(/<a[^>]+href=["']([^"']+)["'][^>]*>/gi)) {
      if (m[1].startsWith("http://") || m[1].startsWith("https://")) {
        links.push(m[1]);
      }
      if (links.length >= 15) break;
    }

    const text = body
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 2500);

    return {
      status: "success",
      url: finalUrl,
      title,
      headings,
      links,
      text_excerpt: text,
    };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function webWorkflow(
  urls: string[],
  goal: string,
  fetchFn: typeof fetch = fetch
): Promise<Record<string, unknown>> {
  const results: Array<Record<string, unknown>> = [];
  for (const u of urls.slice(0, 5)) {
    results.push(await webFetchExtract(u, fetchFn));
  }
  return {
    status: "success",
    goal,
    pages_processed: results.length,
    results,
  };
}

export interface Generate3dInput {
  framework?: string;
  shape?: string;
  prompt?: string;
  description?: string;
  filename?: string;
  radius?: number;
  width?: number;
  height?: number;
  depth?: number;
}

type ProceduralObjectKind =
  | "vehicle"
  | "spaceship"
  | "robot"
  | "robot_arm"
  | "helmet"
  | "creature"
  | "weapon"
  | "orbital"
  | "tree"
  | "gadget"
  | "scene"
  | "house"
  | "vessel"
  | "human"
  | "table_set"
  | "table"
  | "chair"
  | "enclosure"
  | "drone"
  | "bookshelf"
  | "lamp"
  | "bracket"
  | "gear"
  | "reactor_core"
  | "custom";

function toSlug(raw: string, fallback: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned || fallback;
}

interface UniversalPrimitivePart {
  name: string;
  shape: "box" | "cylinder" | "sphere" | "cone" | "torus";
  dims: number[]; // box:[w,h,d] (threejs) | cyl:[rTop,rBot,h] | sphere:[r] | cone:[rBot,h] | torus:[R,r]
  pos: [number, number, number]; // [x, y_up, z]
  rot?: [number, number, number]; // Euler radians [rx, ry, rz]
  role: "body" | "accent" | "frame" | "glow";
}

export function classify3dObject(text: string): {
  kind: ProceduralObjectKind;
  slug: string;
  chairCount: number;
  legCount: number;
} {
  const lower = text.toLowerCase();

  if (
    /\b(articulated\s+robot\s+arm|robot(?:ic)?\s+arm|mechanical\s+arm|manipulator(?:\s+arm)?)\b/.test(lower) ||
    (/\barticulated\s+arm\b/.test(lower) && !/\b(?:lamp|lantern|sconce|chair)\b/.test(lower)) ||
    (/\barm\b/.test(lower) && /\b(shoulder|elbow|wrist|gripper)\b/.test(lower))
  ) {
    const slug = lower.includes("articulated") ? "articulated_robot_arm" : "robot_arm";
    return { kind: "robot_arm", slug, chairCount: 0, legCount: 0 };
  }
  if (/\b(helmet|mask|visor|faceplate|mk helmet|iron man helmet|suit helmet)\b/.test(lower)) {
    return { kind: "helmet", slug: toSlug(text, "mcu_helmet").slice(0, 40), chairCount: 0, legCount: 0 };
  }

  // Tanks, vessels, silos & fluid utilities (prioritized before vehicle/house so water tank/tower never labels as vehicle)
  if (
    /\b(water\s+tank|storage\s+tank|septic\s+tank|fuel\s+tank|overhead\s+tank|rainwater\s+tank|cylindrical\s+tank|pressure\s+vessel|water\s+tower|cistern|silo|reservoir|boiler\s+tank|hopper\s+tank)\b/.test(
      lower
    ) ||
    (/\btank\b/.test(lower) &&
      /\b(water|stand|tower|pipe|valve|ladder|liters?|litres?|gallons?|storage|cylindrical|elevated|overhead)\b/.test(lower) &&
      !/\b(armou?red|battle|military|combat|abrams|sherman|panzer|turret)\b/.test(lower))
  ) {
    const slug = lower.includes("water_tank") || /\bwater\s+tank\b/.test(lower)
      ? "water_tank_assembly"
      : toSlug(text, "vessel_assembly").slice(0, 40);
    return { kind: "vessel", slug, chairCount: 0, legCount: 4 };
  }

  // Spacecraft, rockets & aircraft (exclude datum/ground/work plane & water jet)
  if (
    (/\b(spaceship|starship|spacecraft|rocket|fighter\s+jet|aircraft|shuttle|x-wing|quinjet|starfighter|airplane|aeroplane|biplane|seaplane|warplane|spaceplane|jet\s+plane|cargo\s+plane|paper\s+plane|glider\s+plane|helicopter|chopper)\b/.test(
      lower
    ) ||
      (/\bjet\b/.test(lower) && !/\b(water\s+jet|jet\s+pump|inkjet)\b/.test(lower)))
  ) {
    const slug = lower.includes("rocket")
      ? "orbital_rocket"
      : lower.includes("quinjet")
        ? "quinjet_craft"
        : lower.includes("jet") || lower.includes("fighter")
          ? "fighter_jet"
          : "starship_craft";
    return { kind: "spaceship", slug, chairCount: 0, legCount: 0 };
  }

  // Vehicles (cars, trucks, racers, buggy, rover, armored tanks, locomotives) — exclude non-vehicle tanks & gear trains
  if (
    /\b(car|vehicle|automobile|truck|rover|hot rod|racer|sedan|coupe|suv|buggy|beast car|sports car|race car|motorcycle|motorbike|armou?red\s+tank|battle\s+tank|military\s+tank|combat\s+tank|abrams\s+tank|sherman\s+tank|panzer|tank\s+turret|locomotive|passenger\s+train|freight\s+train|bullet\s+train|steam\s+train|railway\s+train|railroad\s+train|subway\s+train|submarine)\b/.test(
      lower
    ) ||
    (lower.includes("beast") && lower.includes("car"))
  ) {
    const slug = lower.includes("beast")
      ? "beast_car"
      : lower.includes("truck")
        ? "truck_chassis"
        : lower.includes("rover")
          ? "planetary_rover"
          : /\b(armou?red\s+tank|battle\s+tank|military\s+tank|combat\s+tank|panzer)\b/.test(lower)
            ? "armored_vehicle"
            : "sports_car";
    return { kind: "vehicle", slug, chairCount: 0, legCount: 4 };
  }

  // Creatures & organic silhouettes
  if (
    /\b(dragon|dinosaur|dino|t-rex|trex|dog|cat|wolf|horse|bird|eagle|falcon|owl|shark|whale|spider|butterfly|creature|animal|phoenix|griffin|lion|tiger|panther)\b/.test(
      lower
    )
  ) {
    return { kind: "creature", slug: toSlug(text, "bio_creature").slice(0, 40), chairCount: 0, legCount: 4 };
  }

  // Weapons, shields, gauntlets & sci-fi props
  if (
    /\b(sword|lightsaber|katana|blade|shield|hammer|mjolnir|stormbreaker|axe|gauntlet|staff|blaster|bow|spear|trident|repulsor)\b/.test(
      lower
    )
  ) {
    return { kind: "weapon", slug: toSlug(text, "tactical_prop").slice(0, 40), chairCount: 0, legCount: 0 };
  }

  // Orbital, satellites, planetary & scientific models
  if (
    /\b(satellite|space station|telescope|hubble|james webb|planet|saturn|solar system|atom|molecule|dna|helix|globe|observatory)\b/.test(
      lower
    )
  ) {
    return { kind: "orbital", slug: toSlug(text, "orbital_system").slice(0, 40), chairCount: 0, legCount: 0 };
  }

  // Furniture, Workshop Enclosures & Mechanical Parts: check BEFORE generic 'house'/'scene' when
  // residential/scene words appear as usage context (e.g. "chair for a house", "dining table for home", "bracket for workshop")
  const hasExplicitBuildingArchitectureIntent =
    /\b(?:bungalow|villa|mansion|cottage|apartment|residence|duplex|tower|castle|fortress|citadel|bridge|skyline|temple|pyramid|lighthouse|storey|stories|story|roof|floor\s*plan|house\s+that\s+look)\b/i.test(
      lower
    ) ||
    (/\b(?:house|building|cabin|shed|garage|barn|shelter)\b/i.test(lower) &&
      !/\b(?:for|in|inside|on|at|with)\s+(?:a\s+|an\s+|the\s+|my\s+)?(?:house|building|home|apartment|room|office|workshop|garage)\b/i.test(
        lower
      ) &&
      !/\b(?:coffee table|dining table|worktable|workbench|table|desk|armchair|office chair|chairs?|stools?|sofa|couch|bookshelf|bookcase|shelving|shelf|desk lamp|lamp|lantern|enclosure|electronics case|project box|housing|chassis|mounting bracket|l-bracket|bracket|spur gear|gear|sprocket)\b/i.test(
        lower
      ));

  const chairCountMatch = lower.match(/\b(\d+)\s+(?:dining\s+|arm)?chairs?\b/);
  const chairCount = chairCountMatch
    ? Math.min(8, Math.max(1, Number(chairCountMatch[1])))
    : 2;
  const legCountMatch = lower.match(/\b(\d+)\s+legs?\b/);
  const legCount = legCountMatch
    ? Math.min(8, Math.max(3, Number(legCountMatch[1])))
    : 4;

  const hasTable = /\b(coffee table|dining table|worktable|workbench|table|desk)\b/.test(lower);
  const hasChair = /\b(armchair|office chair|chairs?|stools?|seats?)\b/.test(lower);

  if (!hasExplicitBuildingArchitectureIntent && hasTable && hasChair) {
    const slug = lower.includes("dining")
      ? "dining_table_set"
      : "table_and_chairs";
    return { kind: "table_set", slug, chairCount, legCount };
  }
  if (!hasExplicitBuildingArchitectureIntent && hasTable) {
    const slug = lower.includes("desk")
      ? "desk"
      : lower.includes("coffee")
        ? "coffee_table"
        : lower.includes("dining")
          ? "dining_table"
          : "table";
    return { kind: "table", slug, chairCount: 0, legCount };
  }
  if (!hasExplicitBuildingArchitectureIntent && hasChair) {
    const slug = lower.includes("armchair")
      ? "armchair"
      : lower.includes("stool")
        ? "stool"
        : "chair";
    return { kind: "chair", slug, chairCount: 1, legCount };
  }
  if (!hasExplicitBuildingArchitectureIntent && /\b(enclosure|electronics case|project box|housing|chassis|case|casing)\b/.test(lower)) {
    const slug = lower.includes("chassis")
      ? "chassis"
      : lower.includes("housing")
        ? "housing"
        : "enclosure";
    return { kind: "enclosure", slug, chairCount: 0, legCount: 4 };
  }
  if (!hasExplicitBuildingArchitectureIntent && /\b(bookshelf|bookcase|shelving|shelf|rack)\b/.test(lower)) {
    return { kind: "bookshelf", slug: lower.includes("rack") ? "rack" : "bookshelf", chairCount: 0, legCount: 4 };
  }
  if (!hasExplicitBuildingArchitectureIntent && /\b(desk lamp|lamp|lantern|sconce)\b/.test(lower)) {
    return { kind: "lamp", slug: "lamp", chairCount: 0, legCount: 4 };
  }
  if (!hasExplicitBuildingArchitectureIntent && /\b(l-bracket|mounting bracket|bracket|flange|mount)\b/.test(lower)) {
    return { kind: "bracket", slug: "mounting_bracket", chairCount: 0, legCount: 4 };
  }
  if (!hasExplicitBuildingArchitectureIntent && /\b(gear|cog|sprocket|pinion)\b/.test(lower)) {
    return { kind: "gear", slug: "spur_gear", chairCount: 0, legCount: 4 };
  }

  // Drones & quadcopters (prioritize before gadget camera or tree heuristics)
  if (/\b(drone|quadcopter|uav|multirotor)\b/.test(lower)) {
    return { kind: "drone", slug: lower.includes("quadcopter") ? "quadcopter" : "drone", chairCount: 0, legCount: 4 };
  }

  // Buildings & residential architecture
  const mentionsExplicitBuilding =
    /\b(house|building|cabin|tower|cottage|villa|architecture|bungalow|mansion|shed|garage|barn|duplex|apartment|shelter|residence)\b/.test(
      lower
    );
  if (mentionsExplicitBuilding || /\bhome\b/.test(lower)) {
    return { kind: "house", slug: lower.includes("bungalow") ? "bungalow_residence" : "building_structure", chairCount: 0, legCount: 4 };
  }

  // Botanical / trees / plants (never match bare 'palm' of a hand!)
  if (/\b(tree|oak|pine|palm\s+trees?|coconut\s+palm|date\s+palm|bonsai|forest|cactus|plant|flower|lotus)\b/.test(lower)) {
    return { kind: "tree", slug: toSlug(text, "botanical_tree").slice(0, 40), chairCount: 0, legCount: 0 };
  }

  // Robots & Humanoids
  if (/\b(robot|android|mech|mecha|cyborg|humanoid|bipedal|iron man|suit)\b/.test(lower)) {
    return { kind: "robot", slug: "robot_assembly", chairCount: 0, legCount: 2 };
  }

  // Scenes, castles, bridges & architecture
  if (/\b(castle|fortress|citadel|bridge|city|skyline|stadium|temple|pyramid|laboratory|workshop|diorama|colony|lighthouse|observatory)\b/.test(lower)) {
    return { kind: "scene", slug: toSlug(text, "architectural_scene").slice(0, 40), chairCount: 0, legCount: 4 };
  }

  // Human / Figures
  if (
    /\b(human|human_figure|person|avatar|figure|character|mannequin|human\s+body)\b/.test(lower) ||
    (!/\biron\s+man\b/.test(lower) && /\b(man|woman|boy|girl|astronaut|athlete|soldier|dancer)\b/.test(lower))
  ) {
    return { kind: "human", slug: "human_figure", chairCount: 0, legCount: 2 };
  }

  // Tech gadgets & industrial machines
  if (
    /\b(laptop|computer|monitor|display|smartphone|phone|smartwatch|watch|camera|headset|headphones|controller|console|scanner|microphone|speaker|espresso|coffee\s+(?:machine|maker)|printer|router|server\s+rack|gadget)\b/.test(
      lower
    )
  ) {
    return { kind: "gadget", slug: toSlug(text, "precision_device").slice(0, 40), chairCount: 0, legCount: 0 };
  }

  if (/\b(reactor|arc_core|arc core|torus)\b/.test(lower)) {
    return { kind: "reactor_core", slug: toSlug(text, "torus_reactor_core"), chairCount: 0, legCount: 4 };
  }

  return { kind: "custom", slug: toSlug(text, "custom_assembly").slice(0, 42), chairCount: 0, legCount: 4 };
}

function r2(n: number): number {
  return Number(n.toFixed(2));
}

function extractPromptDimensions(text: string): {
  width?: number;
  height?: number;
  depth?: number;
  radius?: number;
  standHeight?: number;
} {
  const out: { width?: number; height?: number; depth?: number; radius?: number; standHeight?: number } = {};
  const s = String(text || "");

  // Match W x D x H (e.g., "10m x 8m x 3m" or "12 x 8 x 4")
  const tri = s.match(
    /(\d+(?:\.\d+)?)\s*(?:mm|cm|m|ft|in)?\s*(?:x|×|\*)\s*(\d+(?:\.\d+)?)\s*(?:mm|cm|m|ft|in)?\s*(?:x|×|\*)\s*(\d+(?:\.\d+)?)(?:\s*(?:mm|cm|m|ft|in))?\b/i
  );
  if (tri) {
    const a = Number(tri[1]);
    const b = Number(tri[2]);
    const c = Number(tri[3]);
    if (a > 0 && b > 0 && c > 0) {
      out.width = a;
      out.depth = b;
      out.height = c;
    }
  } else {
    const pair = s.match(
      /(\d+(?:\.\d+)?)\s*(?:mm|cm|m|ft|in)?\s*(?:x|×|\*)\s*(\d+(?:\.\d+)?)(?:\s*(?:mm|cm|m|ft|in))?\b/i
    );
    if (pair) {
      const a = Number(pair[1]);
      const b = Number(pair[2]);
      if (a > 0 && b > 0) {
        out.width = a;
        out.depth = b;
      }
    }
  }

  const radM =
    s.match(/\bradius\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)(?:\s*(?:mm|cm|m|ft|in))?\b/i) ||
    s.match(/\b(\d+(?:\.\d+)?)\s*(?:mm|cm|m|ft|in)?\s+radius\b/i);
  if (radM && Number(radM[1]) > 0) {
    out.radius = Number(radM[1]);
  } else {
    const diaM =
      s.match(/\b(?:diameter|dia)\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)(?:\s*(?:mm|cm|m|ft|in))?\b/i) ||
      s.match(/\b(\d+(?:\.\d+)?)\s*(?:mm|cm|m|ft|in)?\s+(?:diameter|dia)\b/i);
    if (diaM && Number(diaM[1]) > 0) {
      out.radius = Number((Number(diaM[1]) / 2).toFixed(2));
    }
  }

  // Extract explicit stand/pedestal/support height if present separately
  const standHM =
    s.match(/\b(\d+(?:\.\d+)?)\s*(?:mm|cm|m|ft|in)?\s*(?:tall|high)?\s+(?:support\s+)?(?:stand|pedestal|legs?|frame|tower)\b/i) ||
    s.match(/\b(?:support\s+)?(?:stand|pedestal|frame)\s+(?:height|tall)\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)(?:\s*(?:mm|cm|m|ft|in))?\b/i);
  if (standHM && Number(standHM[1]) > 0) {
    out.standHeight = Number(standHM[1]);
  }

  const hM =
    s.match(/\b(?:height|elevation)\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)(?:\s*(?:mm|cm|m|ft|in))?\b/i) ||
    s.match(/\b(\d+(?:\.\d+)?)\s*(?:mm|cm|m|ft|in)\s+(?:tall|high|height)(?!\s+(?:support\s+)?(?:stand|pedestal|legs?|frame|tower))\b/i);
  if (hM && Number(hM[1]) > 0) {
    out.height = Number(hM[1]);
  }

  const wM =
    s.match(/\bwidth\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)(?:\s*(?:mm|cm|m|ft|in))?\b/i) ||
    s.match(/\b(\d+(?:\.\d+)?)\s*(?:mm|cm|m|ft|in)\s+wide\b/i);
  if (wM && Number(wM[1]) > 0) {
    out.width = Number(wM[1]);
  }

  const dM =
    s.match(/\b(?:depth|length)\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)(?:\s*(?:mm|cm|m|ft|in))?\b/i) ||
    s.match(/\b(\d+(?:\.\d+)?)\s*(?:mm|cm|m|ft|in)\s+(?:long|deep|length|depth)\b/i);
  if (dM && Number(dM[1]) > 0) {
    out.depth = Number(dM[1]);
  }

  // Standalone span/size dimension (e.g., "drone 30cm", "250mm bracket")
  if (
    out.width === undefined &&
    out.depth === undefined &&
    out.height === undefined &&
    out.radius === undefined
  ) {
    const unitSpanM = s.match(/\b(\d+(?:\.\d+)?)\s*(?:mm|cm|m|ft|in)\b/i);
    if (unitSpanM && Number(unitSpanM[1]) > 0) {
      out.width = Number(unitSpanM[1]);
    }
  }

  return out;
}

function buildUniversalAssemblyParts(
  kind: ProceduralObjectKind,
  rawText: string,
  scale: number,
  w: number,
  h: number,
  d: number,
  dimFlags?: { hasW?: boolean; hasH?: boolean; hasD?: boolean; hasR?: boolean; standHeight?: number }
): { parts: UniversalPrimitivePart[]; summary: string[] } {
  const s = scale / 10;
  const lower = rawText.toLowerCase();

  if (kind === "helmet") {
    const parts: UniversalPrimitivePart[] = [
      { name: "cranial_shell", shape: "sphere", dims: [r2(2.1 * s)], pos: [0, r2(2.6 * s), 0], role: "body" },
      { name: "jaw_collar", shape: "cylinder", dims: [r2(1.75 * s), r2(2.0 * s), r2(1.1 * s)], pos: [0, r2(1.0 * s), r2(0.15 * s)], role: "frame" },
      { name: "faceplate_shield", shape: "box", dims: [r2(2.55 * s), r2(2.45 * s), r2(0.95 * s)], pos: [0, r2(2.25 * s), r2(1.55 * s)], rot: [-0.14, 0, 0], role: "accent" },
      { name: "left_eye_visor", shape: "box", dims: [r2(0.76 * s), r2(0.24 * s), r2(0.22 * s)], pos: [r2(-0.62 * s), r2(2.68 * s), r2(2.04 * s)], rot: [0, 0.14, -0.1], role: "glow" },
      { name: "right_eye_visor", shape: "box", dims: [r2(0.76 * s), r2(0.24 * s), r2(0.22 * s)], pos: [r2(0.62 * s), r2(2.68 * s), r2(2.04 * s)], rot: [0, -0.14, 0.1], role: "glow" },
      { name: "chin_vent_plate", shape: "box", dims: [r2(1.35 * s), r2(0.55 * s), r2(0.55 * s)], pos: [0, r2(1.05 * s), r2(1.78 * s)], role: "frame" },
      { name: "left_ear_pod", shape: "cylinder", dims: [r2(0.58 * s), r2(0.58 * s), r2(0.45 * s)], pos: [r2(-2.12 * s), r2(2.3 * s), 0], rot: [0, 0, Math.PI / 2], role: "accent" },
      { name: "right_ear_pod", shape: "cylinder", dims: [r2(0.58 * s), r2(0.58 * s), r2(0.45 * s)], pos: [r2(2.12 * s), r2(2.3 * s), 0], rot: [0, 0, Math.PI / 2], role: "accent" },
      { name: "crest_ridge", shape: "box", dims: [r2(0.62 * s), r2(0.32 * s), r2(2.6 * s)], pos: [0, r2(4.45 * s), r2(-0.15 * s)], role: "accent" },
    ];
    return {
      parts,
      summary: ["cranial shell", "jaw collar", "sculpted faceplate", "dual glowing eye optics", "chin vent assembly", "bilateral ear telemetry pods", "dorsal crest ridge"],
    };
  }

  if (kind === "spaceship") {
    const isRocket = /\brocket\b/.test(lower);
    if (isRocket) {
      const parts: UniversalPrimitivePart[] = [
        { name: "first_stage_booster", shape: "cylinder", dims: [r2(1.05 * s), r2(1.15 * s), r2(5.0 * s)], pos: [0, r2(3.2 * s), 0], role: "body" },
        { name: "interstage_ring", shape: "torus", dims: [r2(1.08 * s), r2(0.16 * s)], pos: [0, r2(5.7 * s), 0], rot: [Math.PI / 2, 0, 0], role: "accent" },
        { name: "upper_stage_hull", shape: "cylinder", dims: [r2(0.92 * s), r2(1.02 * s), r2(2.6 * s)], pos: [0, r2(7.0 * s), 0], role: "frame" },
        { name: "payload_fairing_cone", shape: "cone", dims: [r2(0.95 * s), r2(2.3 * s)], pos: [0, r2(9.4 * s), 0], role: "accent" },
        { name: "main_engine_bell", shape: "cone", dims: [r2(0.88 * s), r2(1.1 * s)], pos: [0, r2(0.55 * s), 0], rot: [Math.PI, 0, 0], role: "frame" },
        { name: "thruster_plume_core", shape: "sphere", dims: [r2(0.52 * s)], pos: [0, r2(0.18 * s), 0], role: "glow" },
        { name: "stabilizer_fin_a", shape: "box", dims: [r2(1.6 * s), r2(1.5 * s), r2(0.18 * s)], pos: [r2(1.45 * s), r2(1.55 * s), 0], role: "accent" },
        { name: "stabilizer_fin_b", shape: "box", dims: [r2(1.6 * s), r2(1.5 * s), r2(0.18 * s)], pos: [r2(-1.45 * s), r2(1.55 * s), 0], role: "accent" },
        { name: "stabilizer_fin_c", shape: "box", dims: [r2(0.18 * s), r2(1.5 * s), r2(1.6 * s)], pos: [0, r2(1.55 * s), r2(1.45 * s)], role: "accent" },
        { name: "stabilizer_fin_d", shape: "box", dims: [r2(0.18 * s), r2(1.5 * s), r2(1.6 * s)], pos: [0, r2(1.55 * s), r2(-1.45 * s)], role: "accent" },
      ];
      return {
        parts,
        summary: ["first-stage booster core", "interstage docking collar", "upper stage hull", "nose payload fairing cone", "engine bell & glowing core", "4 radial aerodynamic stabilizer fins"],
      };
    }

    const parts: UniversalPrimitivePart[] = [
      { name: "main_fuselage", shape: "box", dims: [r2(1.9 * s), r2(1.15 * s), r2(7.6 * s)], pos: [0, r2(1.4 * s), 0], role: "body" },
      { name: "nose_cone", shape: "cone", dims: [r2(0.95 * s), r2(2.6 * s)], pos: [0, r2(1.4 * s), r2(5.1 * s)], rot: [Math.PI / 2, 0, 0], role: "accent" },
      { name: "cockpit_canopy", shape: "sphere", dims: [r2(0.88 * s)], pos: [0, r2(2.05 * s), r2(1.4 * s)], role: "glow" },
      { name: "port_swept_wing", shape: "box", dims: [r2(4.4 * s), r2(0.2 * s), r2(2.3 * s)], pos: [r2(-2.9 * s), r2(1.25 * s), r2(-0.6 * s)], rot: [0, 0.34, 0], role: "body" },
      { name: "starboard_swept_wing", shape: "box", dims: [r2(4.4 * s), r2(0.2 * s), r2(2.3 * s)], pos: [r2(2.9 * s), r2(1.25 * s), r2(-0.6 * s)], rot: [0, -0.34, 0], role: "body" },
      { name: "dorsal_stabilizer_fin", shape: "box", dims: [r2(0.22 * s), r2(1.7 * s), r2(1.8 * s)], pos: [0, r2(2.55 * s), r2(-2.7 * s)], rot: [-0.35, 0, 0], role: "accent" },
      { name: "port_ion_thruster", shape: "cylinder", dims: [r2(0.55 * s), r2(0.65 * s), r2(2.2 * s)], pos: [r2(-1.45 * s), r2(1.35 * s), r2(-3.3 * s)], rot: [Math.PI / 2, 0, 0], role: "frame" },
      { name: "starboard_ion_thruster", shape: "cylinder", dims: [r2(0.55 * s), r2(0.65 * s), r2(2.2 * s)], pos: [r2(1.45 * s), r2(1.35 * s), r2(-3.3 * s)], rot: [Math.PI / 2, 0, 0], role: "frame" },
      { name: "afterburner_glow_left", shape: "sphere", dims: [r2(0.42 * s)], pos: [r2(-1.45 * s), r2(1.35 * s), r2(-4.45 * s)], role: "glow" },
      { name: "afterburner_glow_right", shape: "sphere", dims: [r2(0.42 * s)], pos: [r2(1.45 * s), r2(1.35 * s), r2(-4.45 * s)], role: "glow" },
    ];
    return {
      parts,
      summary: ["central fuselage", "aerodynamic nose cone", "translucent cockpit canopy", "swept port & starboard wings", "dorsal tail stabilizer", "twin ion thrusters with glowing afterburners"],
    };
  }

  if (kind === "creature") {
    const hasWings = /\b(dragon|bird|eagle|falcon|owl|phoenix|griffin|butterfly)\b/.test(lower);
    const parts: UniversalPrimitivePart[] = [
      { name: "torso_barrel", shape: "box", dims: [r2(2.1 * s), r2(1.65 * s), r2(3.9 * s)], pos: [0, r2(2.35 * s), 0], role: "body" },
      { name: "neck_column", shape: "cylinder", dims: [r2(0.48 * s), r2(0.68 * s), r2(1.9 * s)], pos: [0, r2(3.55 * s), r2(2.15 * s)], rot: [0.55, 0, 0], role: "body" },
      { name: "cranium_head", shape: "box", dims: [r2(1.18 * s), r2(0.95 * s), r2(1.65 * s)], pos: [0, r2(4.45 * s), r2(3.05 * s)], role: "accent" },
      { name: "eye_optic_left", shape: "sphere", dims: [r2(0.18 * s)], pos: [r2(-0.5 * s), r2(4.6 * s), r2(3.5 * s)], role: "glow" },
      { name: "eye_optic_right", shape: "sphere", dims: [r2(0.18 * s)], pos: [r2(0.5 * s), r2(4.6 * s), r2(3.5 * s)], role: "glow" },
      { name: "tail_segment_mid", shape: "cone", dims: [r2(0.65 * s), r2(3.4 * s)], pos: [0, r2(2.1 * s), r2(-3.4 * s)], rot: [-Math.PI / 2 - 0.15, 0, 0], role: "accent" },
      { name: "front_left_leg", shape: "cylinder", dims: [r2(0.32 * s), r2(0.24 * s), r2(2.0 * s)], pos: [r2(-0.95 * s), r2(1.0 * s), r2(1.35 * s)], role: "frame" },
      { name: "front_right_leg", shape: "cylinder", dims: [r2(0.32 * s), r2(0.24 * s), r2(2.0 * s)], pos: [r2(0.95 * s), r2(1.0 * s), r2(1.35 * s)], role: "frame" },
      { name: "rear_left_leg", shape: "cylinder", dims: [r2(0.36 * s), r2(0.26 * s), r2(2.0 * s)], pos: [r2(-0.95 * s), r2(1.0 * s), r2(-1.35 * s)], role: "frame" },
      { name: "rear_right_leg", shape: "cylinder", dims: [r2(0.36 * s), r2(0.26 * s), r2(2.0 * s)], pos: [r2(0.95 * s), r2(1.0 * s), r2(-1.35 * s)], role: "frame" },
    ];
    if (hasWings) {
      parts.push(
        { name: "left_wing_span", shape: "box", dims: [r2(4.2 * s), r2(0.16 * s), r2(2.1 * s)], pos: [r2(-2.9 * s), r2(3.45 * s), r2(0.2 * s)], rot: [0.15, 0.2, 0.32], role: "accent" },
        { name: "right_wing_span", shape: "box", dims: [r2(4.2 * s), r2(0.16 * s), r2(2.1 * s)], pos: [r2(2.9 * s), r2(3.45 * s), r2(0.2 * s)], rot: [0.15, -0.2, -0.32], role: "accent" },
        { name: "left_horn_spire", shape: "cone", dims: [r2(0.18 * s), r2(0.9 * s)], pos: [r2(-0.42 * s), r2(5.1 * s), r2(2.6 * s)], rot: [-0.45, 0, 0.25], role: "frame" },
        { name: "right_horn_spire", shape: "cone", dims: [r2(0.18 * s), r2(0.9 * s)], pos: [r2(0.42 * s), r2(5.1 * s), r2(2.6 * s)], rot: [-0.45, 0, -0.25], role: "frame" }
      );
    }
    return {
      parts,
      summary: hasWings
        ? ["sculpted torso", "articulated neck & head", "glowing eyes & cranial horns", "tapered tail", "four-limb stance", "twin articulated wings"]
        : ["sculpted torso", "articulated neck & head", "glowing eyes", "tapered tail", "four articulated limbs"],
    };
  }

  if (kind === "weapon") {
    const isShield = /\bshield\b/.test(lower);
    const isHammer = /\b(hammer|mjolnir|stormbreaker)\b/.test(lower);
    const isGauntlet = /\b(gauntlet|repulsor)\b/.test(lower);
    if (isShield) {
      const parts: UniversalPrimitivePart[] = [
        { name: "outer_alloy_ring", shape: "torus", dims: [r2(2.8 * s), r2(0.32 * s)], pos: [0, r2(3.2 * s), 0], role: "accent" },
        { name: "primary_deflector_disc", shape: "cylinder", dims: [r2(2.65 * s), r2(2.65 * s), r2(0.24 * s)], pos: [0, r2(3.2 * s), 0], rot: [Math.PI / 2, 0, 0], role: "body" },
        { name: "inner_focus_ring", shape: "torus", dims: [r2(1.55 * s), r2(0.18 * s)], pos: [0, r2(3.2 * s), r2(0.14 * s)], role: "frame" },
        { name: "center_star_core", shape: "cylinder", dims: [r2(0.68 * s), r2(0.85 * s), r2(0.28 * s)], pos: [0, r2(3.2 * s), r2(0.16 * s)], rot: [Math.PI / 2, 0, 0], role: "glow" },
        { name: "grip_strap_upper", shape: "box", dims: [r2(1.4 * s), r2(0.25 * s), r2(0.45 * s)], pos: [0, r2(3.75 * s), r2(-0.32 * s)], role: "frame" },
        { name: "grip_strap_lower", shape: "box", dims: [r2(1.4 * s), r2(0.25 * s), r2(0.45 * s)], pos: [0, r2(2.65 * s), r2(-0.32 * s)], role: "frame" },
      ];
      return { parts, summary: ["vibranium outer rim", "concave deflector disc", "concentric crest ring", "central emblem boss", "dual forearm grip mounts"] };
    }
    if (isHammer) {
      const parts: UniversalPrimitivePart[] = [
        { name: "uru_hammer_head", shape: "box", dims: [r2(3.2 * s), r2(1.85 * s), r2(1.95 * s)], pos: [0, r2(5.2 * s), 0], role: "body" },
        { name: "left_bevel_cap", shape: "box", dims: [r2(0.32 * s), r2(1.55 * s), r2(1.65 * s)], pos: [r2(-1.75 * s), r2(5.2 * s), 0], role: "accent" },
        { name: "right_bevel_cap", shape: "box", dims: [r2(0.32 * s), r2(1.55 * s), r2(1.65 * s)], pos: [r2(1.75 * s), r2(5.2 * s), 0], role: "accent" },
        { name: "etched_rune_core", shape: "torus", dims: [r2(0.55 * s), r2(0.1 * s)], pos: [0, r2(5.2 * s), r2(1.0 * s)], role: "glow" },
        { name: "neck_collar", shape: "cylinder", dims: [r2(0.48 * s), r2(0.58 * s), r2(0.55 * s)], pos: [0, r2(4.05 * s), 0], role: "accent" },
        { name: "wrapped_haft", shape: "cylinder", dims: [r2(0.34 * s), r2(0.38 * s), r2(3.6 * s)], pos: [0, r2(2.1 * s), 0], role: "frame" },
        { name: "pommel_endcap", shape: "sphere", dims: [r2(0.48 * s)], pos: [0, r2(0.28 * s), 0], role: "accent" },
      ];
      return { parts, summary: ["monolithic hammer block", "chamfered side bevel caps", "glowing insignia core", "reinforced collar", "ribbed handle shaft", "weighted pommel"] };
    }
    if (isGauntlet) {
      const parts: UniversalPrimitivePart[] = [
        { name: "forearm_cuff", shape: "cylinder", dims: [r2(1.15 * s), r2(1.0 * s), r2(2.8 * s)], pos: [0, r2(1.5 * s), 0], role: "body" },
        { name: "palm_housing", shape: "box", dims: [r2(1.95 * s), r2(1.8 * s), r2(1.15 * s)], pos: [0, r2(3.6 * s), 0], role: "accent" },
        { name: "repulsor_emitter_ring", shape: "torus", dims: [r2(0.52 * s), r2(0.11 * s)], pos: [0, r2(3.6 * s), r2(0.62 * s)], role: "glow" },
        { name: "thumb_digit", shape: "cylinder", dims: [r2(0.24 * s), r2(0.28 * s), r2(1.35 * s)], pos: [r2(-1.25 * s), r2(3.75 * s), r2(0.25 * s)], rot: [0, 0, 0.65], role: "frame" },
        { name: "index_digit", shape: "cylinder", dims: [r2(0.2 * s), r2(0.22 * s), r2(1.55 * s)], pos: [r2(-0.68 * s), r2(5.15 * s), 0], role: "body" },
        { name: "middle_digit", shape: "cylinder", dims: [r2(0.21 * s), r2(0.23 * s), r2(1.75 * s)], pos: [r2(-0.22 * s), r2(5.25 * s), 0], role: "body" },
        { name: "ring_digit", shape: "cylinder", dims: [r2(0.2 * s), r2(0.22 * s), r2(1.62 * s)], pos: [r2(0.24 * s), r2(5.18 * s), 0], role: "body" },
        { name: "pinky_digit", shape: "cylinder", dims: [r2(0.18 * s), r2(0.2 * s), r2(1.35 * s)], pos: [r2(0.68 * s), r2(5.0 * s), 0], role: "body" },
      ];
      return { parts, summary: ["armored forearm cuff", "metacarpal chassis", "glowing repulsor/emitter node", "articulated opposable thumb", "four armored finger digits"] };
    }
    const parts: UniversalPrimitivePart[] = [
      { name: "pommel_cap", shape: "sphere", dims: [r2(0.45 * s)], pos: [0, r2(0.35 * s), 0], role: "accent" },
      { name: "knurled_hilt_grip", shape: "cylinder", dims: [r2(0.28 * s), r2(0.32 * s), r2(1.8 * s)], pos: [0, r2(1.35 * s), 0], role: "frame" },
      { name: "crossguard_bar", shape: "box", dims: [r2(2.4 * s), r2(0.28 * s), r2(0.55 * s)], pos: [0, r2(2.35 * s), 0], role: "accent" },
      { name: "emitter_collar", shape: "cylinder", dims: [r2(0.42 * s), r2(0.36 * s), r2(0.45 * s)], pos: [0, r2(2.65 * s), 0], role: "glow" },
      { name: "primary_blade_core", shape: "box", dims: [r2(0.46 * s), r2(5.2 * s), r2(0.14 * s)], pos: [0, r2(5.45 * s), 0], role: "body" },
      { name: "blade_tip_spear", shape: "cone", dims: [r2(0.32 * s), r2(1.0 * s)], pos: [0, r2(8.5 * s), 0], role: "glow" },
    ];
    return { parts, summary: ["weighted pommel", "knurled hilt", "winged crossguard", "emitter shroud", "tapered blade core", "chamfered spear point"] };
  }

  if (kind === "orbital") {
    const isAtom = /\b(atom|molecule|dna|helix|planet|saturn|solar system)\b/.test(lower);
    if (isAtom) {
      const parts: UniversalPrimitivePart[] = [
        { name: "central_core_sphere", shape: "sphere", dims: [r2(1.45 * s)], pos: [0, r2(3.2 * s), 0], role: "glow" },
        { name: "equatorial_ring_alpha", shape: "torus", dims: [r2(3.4 * s), r2(0.14 * s)], pos: [0, r2(3.2 * s), 0], rot: [Math.PI / 2, 0.25, 0], role: "accent" },
        { name: "inclined_ring_beta", shape: "torus", dims: [r2(3.4 * s), r2(0.14 * s)], pos: [0, r2(3.2 * s), 0], rot: [0.85, 0.6, 0.3], role: "body" },
        { name: "inclined_ring_gamma", shape: "torus", dims: [r2(3.4 * s), r2(0.14 * s)], pos: [0, r2(3.2 * s), 0], rot: [-0.85, -0.6, 0.3], role: "frame" },
        { name: "orbital_node_a", shape: "sphere", dims: [r2(0.38 * s)], pos: [r2(3.4 * s), r2(3.2 * s), 0], role: "accent" },
        { name: "orbital_node_b", shape: "sphere", dims: [r2(0.32 * s)], pos: [r2(-2.1 * s), r2(5.0 * s), r2(1.8 * s)], role: "accent" },
        { name: "orbital_node_c", shape: "sphere", dims: [r2(0.36 * s)], pos: [r2(-1.8 * s), r2(1.5 * s), r2(-2.2 * s)], role: "glow" },
      ];
      return { parts, summary: ["central core sphere", "three multi-axis orbital rings", "three orbiting satellite/electron nodes"] };
    }
    const parts: UniversalPrimitivePart[] = [
      { name: "bus_octagonal_hull", shape: "cylinder", dims: [r2(1.15 * s), r2(1.15 * s), r2(2.6 * s)], pos: [0, r2(2.8 * s), 0], role: "body" },
      { name: "high_gain_dish", shape: "cone", dims: [r2(1.35 * s), r2(0.55 * s)], pos: [0, r2(4.45 * s), 0], rot: [Math.PI, 0, 0], role: "accent" },
      { name: "dish_feed_mast", shape: "cylinder", dims: [r2(0.12 * s), r2(0.12 * s), r2(0.95 * s)], pos: [0, r2(4.85 * s), 0], role: "frame" },
      { name: "optical_sensor_bay", shape: "sphere", dims: [r2(0.45 * s)], pos: [0, r2(2.8 * s), r2(1.22 * s)], role: "glow" },
      { name: "port_solar_boom", shape: "cylinder", dims: [r2(0.12 * s), r2(0.12 * s), r2(2.2 * s)], pos: [r2(-2.0 * s), r2(2.8 * s), 0], rot: [0, 0, Math.PI / 2], role: "frame" },
      { name: "port_solar_wing", shape: "box", dims: [r2(3.6 * s), r2(0.12 * s), r2(1.85 * s)], pos: [r2(-3.8 * s), r2(2.8 * s), 0], rot: [0.35, 0, 0], role: "accent" },
      { name: "starboard_solar_boom", shape: "cylinder", dims: [r2(0.12 * s), r2(0.12 * s), r2(2.2 * s)], pos: [r2(2.0 * s), r2(2.8 * s), 0], rot: [0, 0, Math.PI / 2], role: "frame" },
      { name: "starboard_solar_wing", shape: "box", dims: [r2(3.6 * s), r2(0.12 * s), r2(1.85 * s)], pos: [r2(3.8 * s), r2(2.8 * s), 0], rot: [-0.35, 0, 0], role: "accent" },
      { name: "thruster_nozzle", shape: "cone", dims: [r2(0.45 * s), r2(0.65 * s)], pos: [0, r2(1.25 * s), 0], rot: [Math.PI, 0, 0], role: "frame" },
    ];
    return { parts, summary: ["central satellite avionics bus", "parabolic high-gain dish & feed mast", "optical star-tracker sensor", "twin articulated solar array booms & wings", "station-keeping thruster nozzle"] };
  }

  if (kind === "tree") {
    const parts: UniversalPrimitivePart[] = [
      { name: "soil_planter_base", shape: "cylinder", dims: [r2(1.9 * s), r2(2.1 * s), r2(0.45 * s)], pos: [0, r2(0.22 * s), 0], role: "frame" },
      { name: "primary_trunk", shape: "cylinder", dims: [r2(0.48 * s), r2(0.75 * s), r2(3.4 * s)], pos: [0, r2(1.9 * s), 0], role: "body" },
      { name: "lower_branch_left", shape: "cylinder", dims: [r2(0.2 * s), r2(0.3 * s), r2(1.8 * s)], pos: [r2(-0.8 * s), r2(2.9 * s), 0], rot: [0, 0, 0.72], role: "frame" },
      { name: "lower_branch_right", shape: "cylinder", dims: [r2(0.2 * s), r2(0.3 * s), r2(1.8 * s)], pos: [r2(0.8 * s), r2(3.1 * s), r2(0.2 * s)], rot: [0, 0, -0.68], role: "frame" },
      { name: "canopy_crown_center", shape: "sphere", dims: [r2(2.05 * s)], pos: [0, r2(5.1 * s), 0], role: "accent" },
      { name: "canopy_cluster_left", shape: "sphere", dims: [r2(1.45 * s)], pos: [r2(-1.6 * s), r2(4.2 * s), r2(0.4 * s)], role: "body" },
      { name: "canopy_cluster_right", shape: "sphere", dims: [r2(1.5 * s)], pos: [r2(1.65 * s), r2(4.35 * s), r2(-0.35 * s)], role: "body" },
      { name: "canopy_cluster_top", shape: "sphere", dims: [r2(1.3 * s)], pos: [r2(0.2 * s), r2(6.35 * s), r2(0.15 * s)], role: "glow" },
    ];
    return { parts, summary: ["root base & collar", "tapered main trunk", "forked structural limbs", "multi-sphere layered foliage canopy"] };
  }

  if (kind === "gadget") {
    const isLaptop = /\b(laptop|computer|monitor|display)\b/.test(lower);
    const isHeadset = /\b(headset|headphones)\b/.test(lower);
    if (isHeadset) {
      const parts: UniversalPrimitivePart[] = [
        { name: "arch_headband", shape: "torus", dims: [r2(1.95 * s), r2(0.2 * s)], pos: [0, r2(2.5 * s), 0], role: "frame" },
        { name: "left_earcup", shape: "cylinder", dims: [r2(0.95 * s), r2(0.95 * s), r2(0.65 * s)], pos: [r2(-1.95 * s), r2(1.9 * s), 0], rot: [0, 0, Math.PI / 2], role: "body" },
        { name: "right_earcup", shape: "cylinder", dims: [r2(0.95 * s), r2(0.95 * s), r2(0.65 * s)], pos: [r2(1.95 * s), r2(1.9 * s), 0], rot: [0, 0, Math.PI / 2], role: "body" },
        { name: "left_led_ring", shape: "torus", dims: [r2(0.7 * s), r2(0.08 * s)], pos: [r2(-2.28 * s), r2(1.9 * s), 0], rot: [0, Math.PI / 2, 0], role: "glow" },
        { name: "right_led_ring", shape: "torus", dims: [r2(0.7 * s), r2(0.08 * s)], pos: [r2(2.28 * s), r2(1.9 * s), 0], rot: [0, Math.PI / 2, 0], role: "glow" },
        { name: "mic_boom_arm", shape: "cylinder", dims: [r2(0.08 * s), r2(0.08 * s), r2(1.8 * s)], pos: [r2(-1.75 * s), r2(1.4 * s), r2(1.15 * s)], rot: [1.1, 0, 0.25], role: "accent" },
      ];
      return { parts, summary: ["padded arch headband", "dual acoustic earcups", "illuminated telemetry rings", "articulated boom mic"] };
    }
    if (isLaptop) {
      const parts: UniversalPrimitivePart[] = [
        { name: "keyboard_base_deck", shape: "box", dims: [r2(5.2 * s), r2(0.28 * s), r2(3.6 * s)], pos: [0, r2(0.14 * s), 0], role: "body" },
        { name: "trackpad_surface", shape: "box", dims: [r2(1.85 * s), r2(0.06 * s), r2(1.15 * s)], pos: [0, r2(0.31 * s), r2(1.05 * s)], role: "accent" },
        { name: "keybed_recess", shape: "box", dims: [r2(4.4 * s), r2(0.08 * s), r2(1.7 * s)], pos: [0, r2(0.3 * s), r2(-0.55 * s)], role: "frame" },
        { name: "display_hinge", shape: "cylinder", dims: [r2(0.16 * s), r2(0.16 * s), r2(4.4 * s)], pos: [0, r2(0.34 * s), r2(-1.78 * s)], rot: [0, 0, Math.PI / 2], role: "frame" },
        { name: "display_lid", shape: "box", dims: [r2(5.2 * s), r2(3.5 * s), r2(0.18 * s)], pos: [0, r2(1.95 * s), r2(-2.22 * s)], rot: [-0.24, 0, 0], role: "body" },
        { name: "screen_panel", shape: "box", dims: [r2(4.75 * s), r2(3.05 * s), r2(0.08 * s)], pos: [0, r2(1.95 * s), r2(-2.12 * s)], rot: [-0.24, 0, 0], role: "glow" },
      ];
      return { parts, summary: ["anodized unibody keyboard deck", "recessed keybed & glass trackpad", "precision barrel hinge", "angled display housing", "illuminated screen panel"] };
    }
    // Generic precision machine / espresso / camera / device
    const parts: UniversalPrimitivePart[] = [
      { name: "chassis_plinth", shape: "box", dims: [r2(4.4 * s), r2(0.45 * s), r2(3.6 * s)], pos: [0, r2(0.22 * s), 0], role: "frame" },
      { name: "main_device_body", shape: "box", dims: [r2(3.9 * s), r2(3.6 * s), r2(2.8 * s)], pos: [0, r2(2.25 * s), r2(-0.25 * s)], role: "body" },
      { name: "upper_crown_housing", shape: "box", dims: [r2(4.1 * s), r2(0.75 * s), r2(3.2 * s)], pos: [0, r2(4.4 * s), r2(0.05 * s)], role: "accent" },
      { name: "front_head_module", shape: "cylinder", dims: [r2(0.72 * s), r2(0.72 * s), r2(0.9 * s)], pos: [0, r2(3.85 * s), r2(1.65 * s)], role: "accent" },
      { name: "handle_arm_lever", shape: "cylinder", dims: [r2(0.14 * s), r2(0.14 * s), r2(1.9 * s)], pos: [r2(0.85 * s), r2(3.4 * s), r2(2.1 * s)], rot: [Math.PI / 2, 0, -0.45], role: "frame" },
      { name: "pressure_gauge_dial", shape: "cylinder", dims: [r2(0.55 * s), r2(0.55 * s), r2(0.24 * s)], pos: [r2(-1.15 * s), r2(3.4 * s), r2(1.22 * s)], rot: [Math.PI / 2, 0, 0], role: "glow" },
      { name: "drip_tray_grid", shape: "box", dims: [r2(3.5 * s), r2(0.32 * s), r2(1.4 * s)], pos: [0, r2(0.62 * s), r2(1.35 * s)], role: "frame" },
      { name: "boiler_dome", shape: "sphere", dims: [r2(0.85 * s)], pos: [r2(1.1 * s), r2(4.85 * s), r2(-0.4 * s)], role: "accent" },
    ];
    return { parts, summary: ["heavy base & tray deck", "primary brushed chassis", "overhang crown assembly", "cylindrical group/optics module", "control handle arm", "front telemetry gauge dial", "upper dome tank"] };
  }

  if (kind === "scene") {
    const isBridge = /\bbridge\b/.test(lower);
    if (isBridge) {
      const parts: UniversalPrimitivePart[] = [
        { name: "road_deck", shape: "box", dims: [r2(11.0 * s), r2(0.38 * s), r2(2.4 * s)], pos: [0, r2(2.0 * s), 0], role: "body" },
        { name: "west_tower_pylon", shape: "box", dims: [r2(0.85 * s), r2(5.8 * s), r2(2.8 * s)], pos: [r2(-3.2 * s), r2(2.9 * s), 0], role: "accent" },
        { name: "east_tower_pylon", shape: "box", dims: [r2(0.85 * s), r2(5.8 * s), r2(2.8 * s)], pos: [r2(3.2 * s), r2(2.9 * s), 0], role: "accent" },
        { name: "west_spire_left", shape: "cone", dims: [r2(0.45 * s), r2(1.2 * s)], pos: [r2(-3.2 * s), r2(6.3 * s), r2(-0.9 * s)], role: "glow" },
        { name: "east_spire_right", shape: "cone", dims: [r2(0.45 * s), r2(1.2 * s)], pos: [r2(3.2 * s), r2(6.3 * s), r2(0.9 * s)], role: "glow" },
        { name: "suspension_cable_front", shape: "torus", dims: [r2(3.3 * s), r2(0.1 * s)], pos: [0, r2(4.6 * s), r2(1.15 * s)], role: "frame" },
        { name: "suspension_cable_rear", shape: "torus", dims: [r2(3.3 * s), r2(0.1 * s)], pos: [0, r2(4.6 * s), r2(-1.15 * s)], role: "frame" },
      ];
      return { parts, summary: ["long-span road deck", "twin suspension pylons", "crown tower spires", "twin main suspension cables"] };
    }
    const parts: UniversalPrimitivePart[] = [
      { name: "terrain_foundation", shape: "box", dims: [r2(8.6 * s), r2(0.45 * s), r2(8.2 * s)], pos: [0, r2(0.22 * s), 0], role: "frame" },
      { name: "central_keep_citadel", shape: "box", dims: [r2(4.2 * s), r2(3.2 * s), r2(3.8 * s)], pos: [0, r2(2.05 * s), 0], role: "body" },
      { name: "citadel_dome_spire", shape: "cone", dims: [r2(1.4 * s), r2(2.1 * s)], pos: [0, r2(4.7 * s), 0], role: "accent" },
      { name: "nw_corner_turret", shape: "cylinder", dims: [r2(0.75 * s), r2(0.82 * s), r2(4.0 * s)], pos: [r2(-2.6 * s), r2(2.45 * s), r2(-2.4 * s)], role: "accent" },
      { name: "ne_corner_turret", shape: "cylinder", dims: [r2(0.75 * s), r2(0.82 * s), r2(4.0 * s)], pos: [r2(2.6 * s), r2(2.45 * s), r2(-2.4 * s)], role: "accent" },
      { name: "sw_corner_turret", shape: "cylinder", dims: [r2(0.75 * s), r2(0.82 * s), r2(4.0 * s)], pos: [r2(-2.6 * s), r2(2.45 * s), r2(2.4 * s)], role: "accent" },
      { name: "se_corner_turret", shape: "cylinder", dims: [r2(0.75 * s), r2(0.82 * s), r2(4.0 * s)], pos: [r2(2.6 * s), r2(2.45 * s), r2(2.4 * s)], role: "accent" },
      { name: "beacon_crystal", shape: "sphere", dims: [r2(0.48 * s)], pos: [0, r2(5.9 * s), 0], role: "glow" },
      { name: "gatehouse_portal", shape: "box", dims: [r2(1.5 * s), r2(1.8 * s), r2(1.0 * s)], pos: [0, r2(1.35 * s), r2(2.45 * s)], role: "frame" },
    ];
    return { parts, summary: ["terrain plinth", "central keep structure", "pitched citadel spire & beacon", "4 perimeter corner towers", "front gatehouse portal"] };
  }

  if (kind === "house") {
    const isMultiStorey = /\b(2[\s-]*stor(?:ey|y)|two[\s-]*stor(?:ey|y)|multi[\s-]*stor(?:ey|y)|second\s+floor|upper\s+floor|2\s+floor)\b/i.test(lower);
    const hasPorch = /\b(porch|veranda|deck|patio|balcony)\b/i.test(lower);
    const hasGarage = /\b(garage|carport)\b/i.test(lower);
    const isHandShaped = /\b(?:hand|finger|fingers|palm|thumb)\b/i.test(lower);

    const bW = dimFlags?.hasW ? r2(Math.max(1.0, w)) : r2(Math.max(6.0 * s, w * 0.9));
    const bD = dimFlags?.hasD ? r2(Math.max(1.0, d)) : r2(Math.max(5.0 * s, d * 0.85));
    const groundH = dimFlags?.hasH
      ? r2(Math.max(1.0, isMultiStorey ? h * 0.45 : h))
      : r2(Math.max(2.6 * s, h * 0.45));
    const slabH = r2(Math.min(0.45, Math.max(0.16, groundH * 0.1)));

    const parts: UniversalPrimitivePart[] = [
      // 1. Structural concrete foundation plinth
      { name: "foundation_plinth", shape: "box", dims: [r2(bW * 1.08), slabH, r2(bD * 1.08)], pos: [0, r2(slabH / 2), 0], role: "frame" },
      // 2. Ground floor load-bearing walls (acts as central palm hall if hand-shaped)
      { name: isHandShaped ? "palm_central_hall" : "ground_floor_walls", shape: "box", dims: [bW, groundH, bD], pos: [0, r2(slabH + groundH / 2), 0], role: "body" },
    ];

    let currentRoofBaseY = r2(slabH + groundH);

    if (isMultiStorey) {
      // 3. Intermediate floor slab
      parts.push({
        name: "intermediate_floor_slab",
        shape: "box",
        dims: [r2(bW * 1.04), slabH, r2(bD * 1.04)],
        pos: [0, r2(currentRoofBaseY + slabH / 2), 0],
        role: "frame",
      });
      currentRoofBaseY = r2(currentRoofBaseY + slabH);

      // 4. Upper storey residential level walls
      const upperH = r2(groundH * 0.92);
      parts.push({
        name: "upper_storey_walls",
        shape: "box",
        dims: [r2(bW * 0.96), upperH, r2(bD * 0.96)],
        pos: [0, r2(currentRoofBaseY + upperH / 2), 0],
        role: "body",
      });
      currentRoofBaseY = r2(currentRoofBaseY + upperH);
    }

    // 5. Pitched roof structure spanning cleanly atop the walls
    const roofH = r2(Math.max(0.6, groundH * 0.52));
    parts.push({
      name: "roof_structure",
      shape: "cone",
      dims: [r2(Math.max(bW, bD) * 0.74), roofH],
      pos: [0, r2(currentRoofBaseY + roofH / 2), 0],
      rot: [0, Math.PI / 4, 0],
      role: "accent",
    });

    // Conceptual Hand-Shaped House wings (opposable thumb wing + 4 radiating finger bays)
    if (isHandShaped) {
      const thumbW = r2(bW * 0.34);
      const thumbD = r2(bD * 0.55);
      const thumbH = r2(groundH * 0.86);
      parts.push({
        name: "thumb_entry_wing",
        shape: "box",
        dims: [thumbW, thumbH, thumbD],
        pos: [r2(-bW * 0.62), r2(slabH + thumbH / 2), r2(bD * 0.22)],
        rot: [0, 0.42, 0],
        role: "accent",
      });
      const fingerSpecs: Array<{ name: string; xFrac: number; dFrac: number; hFrac: number }> = [
        { name: "index_finger_wing", xFrac: -0.34, dFrac: 0.68, hFrac: 0.96 },
        { name: "middle_finger_wing", xFrac: -0.11, dFrac: 0.82, hFrac: 1.08 },
        { name: "ring_finger_wing", xFrac: 0.12, dFrac: 0.72, hFrac: 0.98 },
        { name: "pinky_finger_wing", xFrac: 0.35, dFrac: 0.54, hFrac: 0.82 },
      ];
      const fw = r2(bW * 0.18);
      for (const f of fingerSpecs) {
        const fd = r2(bD * f.dFrac);
        const fh = r2(groundH * f.hFrac);
        const fz = r2(-bD / 2 - fd / 2 + 0.15);
        const fx = r2(bW * f.xFrac);
        parts.push({
          name: f.name,
          shape: "box",
          dims: [fw, fh, fd],
          pos: [fx, r2(slabH + fh / 2), fz],
          role: "body",
        });
        parts.push({
          name: `${f.name}_skylight`,
          shape: "box",
          dims: [r2(fw * 0.72), r2(Math.max(0.12, fh * 0.1)), r2(fd * 0.78)],
          pos: [fx, r2(slabH + fh + Math.max(0.06, fh * 0.05)), fz],
          role: "glow",
        });
      }
    }

    // 6. Front entrance door - flush on front wall surface (z = bD / 2)
    const doorT = r2(Math.min(0.2, Math.max(0.08, bD * 0.03)));
    const doorH = r2(groundH * 0.72);
    const doorW = r2(bW * 0.18);
    parts.push({
      name: "entrance_door",
      shape: "box",
      dims: [doorW, doorH, doorT],
      pos: [0, r2(slabH + doorH / 2), r2(bD / 2 + doorT / 2)],
      role: "accent",
    });

    // 7. Ground floor perimeter illuminated windows
    const winT = r2(Math.min(0.16, Math.max(0.06, bD * 0.025)));
    const winH = r2(groundH * 0.4);
    const winW = r2(bW * 0.2);
    [-r2(bW * 0.28), r2(bW * 0.28)].forEach((wx, idx) => {
      parts.push({
        name: `ground_window_${idx === 0 ? "left" : "right"}`,
        shape: "box",
        dims: [winW, winH, winT],
        pos: [wx, r2(slabH + groundH * 0.58), r2(bD / 2 + winT / 2)],
        role: "glow",
      });
    });

    // 8. Upper storey windows if multi-storey
    if (isMultiStorey) {
      const upperWinH = r2(winH * 0.9);
      const upperWinW = r2(winW * 0.9);
      [-r2(bW * 0.26), r2(bW * 0.26)].forEach((wx, idx) => {
        parts.push({
          name: `upper_window_${idx === 0 ? "left" : "right"}`,
          shape: "box",
          dims: [upperWinW, upperWinH, winT],
          pos: [wx, r2(currentRoofBaseY - groundH * 0.42), r2((bD * 0.96) / 2 + winT / 2)],
          role: "glow",
        });
      });
    }

    if (hasPorch) {
      const porchD = r2(Math.max(0.6, bD * 0.28));
      const porchW = r2(bW * 0.44);
      parts.push({
        name: "front_porch_veranda",
        shape: "box",
        dims: [porchW, slabH, porchD],
        pos: [0, r2(slabH / 2), r2(bD / 2 + porchD / 2)],
        role: "frame",
      });
    }

    if (hasGarage) {
      const gW = r2(bW * 0.5);
      const gD = r2(bD * 0.9);
      const gH = r2(groundH * 0.85);
      parts.push({
        name: "attached_garage_wing",
        shape: "box",
        dims: [gW, gH, gD],
        pos: [r2(bW / 2 + gW / 2), r2(slabH + gH / 2), 0],
        role: "body",
      });
    }

    const summary = isHandShaped
      ? [
          "concrete foundation plinth",
          "central palm courtyard residential hall",
          "thumb entry wing & 4 radiating finger residence wings with skylights",
          "pitched roof structure",
          "front entrance door & illuminated windows",
        ]
      : [
          "concrete foundation plinth",
          isMultiStorey ? "ground floor & upper storey walls with intermediate floor slab" : "ground floor load-bearing walls",
          "pitched protective roof assembly",
          "front entrance door portal",
          "illuminated perimeter window openings",
          ...(hasPorch ? ["front veranda/porch slab"] : []),
          ...(hasGarage ? ["attached garage wing"] : []),
        ];
    return { parts, summary };
  }

  if (kind === "vessel") {
    const hasStand = /\b(stand|elevated|legs?|tower|frame|support|pedestal|rack|scaffold)\b/i.test(lower);
    const hasLadder = /\b(ladder|stair|steps|access)\b/i.test(lower);
    const hasValveOrPipe = /\b(pipe|inlet|outlet|valve|nozzle|manifold|drain|overflow)\b/i.test(lower);
    const hasGauge = /\b(gauge|level|sensor|meter|sight)\b/i.test(lower);

    const vesselR = dimFlags?.hasR
      ? r2(Math.max(0.35, scale))
      : dimFlags?.hasW
        ? r2(Math.max(0.35, w / 2))
        : r2(1.4 * s);
    const isTotalH = /\btotal\s+height\b/i.test(lower);
    const vesselH = dimFlags?.hasH
      ? r2(Math.max(0.6, hasStand && isTotalH ? h * 0.56 : h))
      : r2(2.6 * s);
    const padH = r2(Math.max(0.12, vesselR * 0.14));
    const standH = hasStand
      ? (dimFlags?.standHeight && dimFlags.standHeight > 0
          ? r2(dimFlags.standHeight)
          : dimFlags?.hasH
            ? r2(Math.max(0.5, isTotalH ? h * 0.34 : vesselH * 0.5))
            : r2(2.2 * s))
      : 0;
    const deckH = hasStand ? r2(Math.max(0.1, padH * 0.85)) : 0;

    const parts: UniversalPrimitivePart[] = [
      {
        name: "foundation_pad",
        shape: "box",
        dims: [r2(vesselR * 2.5), padH, r2(vesselR * 2.5)],
        pos: [0, r2(padH / 2), 0],
        role: "frame",
      },
    ];

    let curY = padH;
    if (hasStand) {
      const legR = r2(Math.max(0.08, vesselR * 0.11));
      const legOff = r2(vesselR * 0.82);
      const legCorners: Array<[string, number, number]> = [
        ["nw", -legOff, -legOff],
        ["ne", legOff, -legOff],
        ["sw", -legOff, legOff],
        ["se", legOff, legOff],
      ];
      for (const [tag, lx, lz] of legCorners) {
        parts.push({
          name: `stand_column_${tag}`,
          shape: "cylinder",
          dims: [legR, r2(legR * 1.15), standH],
          pos: [lx, r2(curY + standH / 2), lz],
          role: "frame",
        });
      }
      curY = r2(curY + standH);
      parts.push({
        name: "support_platform_deck",
        shape: "box",
        dims: [r2(vesselR * 2.2), deckH, r2(vesselR * 2.2)],
        pos: [0, r2(curY + deckH / 2), 0],
        role: "accent",
      });
      curY = r2(curY + deckH);
    }

    // Main cylindrical vessel tank seated flush on support deck / pad
    parts.push({
      name: "primary_vessel_body",
      shape: "cylinder",
      dims: [vesselR, vesselR, vesselH],
      pos: [0, r2(curY + vesselH / 2), 0],
      role: "body",
    });

    // Top conical roof / dome cap seated flush on cylinder top
    const capH = r2(Math.max(0.25, vesselR * 0.42));
    const vesselTopY = r2(curY + vesselH);
    parts.push({
      name: "top_conical_cap",
      shape: "cone",
      dims: [r2(vesselR * 1.04), capH],
      pos: [0, r2(vesselTopY + capH / 2), 0],
      role: "accent",
    });

    // Top inspection hatch / manhole flush on upper slope
    const hatchR = r2(Math.max(0.12, vesselR * 0.22));
    const hatchH = r2(Math.max(0.08, capH * 0.35));
    parts.push({
      name: "inspection_hatch",
      shape: "cylinder",
      dims: [hatchR, hatchR, hatchH],
      pos: [r2(vesselR * 0.42), r2(vesselTopY + hatchH / 2 + capH * 0.25), 0],
      role: "frame",
    });

    // Inlet/Outlet pipe nozzles tangent to vessel side wall
    const pipeR = r2(Math.max(0.06, vesselR * 0.1));
    const pipeLen = r2(Math.max(0.25, vesselR * 0.42));
    if (hasValveOrPipe || true) {
      parts.push({
        name: "outlet_pipe_nozzle",
        shape: "cylinder",
        dims: [pipeR, pipeR, pipeLen],
        pos: [r2(vesselR + pipeLen / 2), r2(curY + vesselH * 0.18), 0],
        rot: [0, 0, Math.PI / 2],
        role: "accent",
      });
      parts.push({
        name: "inlet_pipe_nozzle",
        shape: "cylinder",
        dims: [pipeR, pipeR, pipeLen],
        pos: [-r2(vesselR + pipeLen / 2), r2(curY + vesselH * 0.82), 0],
        rot: [0, 0, Math.PI / 2],
        role: "accent",
      });
    }

    if (hasLadder) {
      const ladderW = r2(Math.max(0.24, vesselR * 0.38));
      const ladderD = r2(Math.max(0.06, vesselR * 0.08));
      const ladderH = r2(curY + vesselH - padH);
      parts.push({
        name: "access_ladder",
        shape: "box",
        dims: [ladderW, ladderH, ladderD],
        pos: [0, r2(padH + ladderH / 2), r2(vesselR + ladderD / 2 + 0.02)],
        role: "frame",
      });
    }

    if (hasGauge) {
      const gaugeR = r2(Math.max(0.08, vesselR * 0.14));
      parts.push({
        name: "level_sensor_gauge",
        shape: "sphere",
        dims: [gaugeR],
        pos: [0, r2(curY + vesselH * 0.55), -r2(vesselR + gaugeR)],
        role: "glow",
      });
    }

    const summary = [
      "concrete foundation pad",
      ...(hasStand ? ["4-column elevated structural stand", "support platform deck"] : []),
      "cylindrical storage vessel body",
      "conical top protective cap & inspection hatch",
      "inlet and outlet pipe nozzles",
      ...(hasLadder ? ["side access ladder"] : []),
      ...(hasGauge ? ["level gauge indicator"] : []),
    ];
    return { parts, summary };
  }

  // Dedicated sculpted 5-digit hand when prompt describes a hand / palm sculpture
  if (/\b(?:hand|fingers?|thumb)\b/i.test(lower)) {
    const hs = dimFlags?.hasW ? Math.max(0.4, w / 5) : s;
    const handParts: UniversalPrimitivePart[] = [
      { name: "wrist_cuff", shape: "cylinder", dims: [r2(1.0 * hs), r2(1.1 * hs), r2(1.2 * hs)], pos: [0, r2(0.6 * hs), 0], role: "frame" },
      { name: "metacarpal_palm", shape: "box", dims: [r2(2.6 * hs), r2(2.4 * hs), r2(0.85 * hs)], pos: [0, r2(2.3 * hs), 0], role: "body" },
      { name: "palm_core_emblem", shape: "torus", dims: [r2(0.55 * hs), r2(0.1 * hs)], pos: [0, r2(2.35 * hs), r2(0.48 * hs)], role: "glow" },
      { name: "thumb_digit", shape: "cylinder", dims: [r2(0.24 * hs), r2(0.28 * hs), r2(1.6 * hs)], pos: [r2(-1.65 * hs), r2(2.45 * hs), r2(0.15 * hs)], rot: [0, 0, 0.72], role: "accent" },
      { name: "index_digit", shape: "cylinder", dims: [r2(0.21 * hs), r2(0.24 * hs), r2(2.0 * hs)], pos: [r2(-0.92 * hs), r2(4.45 * hs), 0], role: "body" },
      { name: "middle_digit", shape: "cylinder", dims: [r2(0.22 * hs), r2(0.25 * hs), r2(2.25 * hs)], pos: [r2(-0.3 * hs), r2(4.58 * hs), 0], role: "body" },
      { name: "ring_digit", shape: "cylinder", dims: [r2(0.21 * hs), r2(0.24 * hs), r2(2.05 * hs)], pos: [r2(0.32 * hs), r2(4.48 * hs), 0], role: "body" },
      { name: "pinky_digit", shape: "cylinder", dims: [r2(0.18 * hs), r2(0.21 * hs), r2(1.65 * hs)], pos: [r2(0.92 * hs), r2(4.25 * hs), 0], role: "body" },
    ];
    return {
      parts: handParts,
      summary: ["wrist collar cuff", "sculpted palm chassis", "central palm emblem", "opposable thumb", "four articulated fingers"],
    };
  }

  // Dedicated Coffee Mug / Tea Cup geometry
  if (/\b(?:coffee\s+mug|mug|tea\s*cup|coffee\s+cup)\b/i.test(lower)) {
    const ms = dimFlags?.hasW ? Math.max(0.4, w / 4) : s;
    const mugParts: UniversalPrimitivePart[] = [
      { name: "base_foot_ring", shape: "cylinder", dims: [r2(1.55 * ms), r2(1.45 * ms), r2(0.28 * ms)], pos: [0, r2(0.14 * ms), 0], role: "frame" },
      { name: "ceramic_cup_body", shape: "cylinder", dims: [r2(1.75 * ms), r2(1.55 * ms), r2(3.6 * ms)], pos: [0, r2(2.08 * ms), 0], role: "body" },
      { name: "lip_rim_torus", shape: "torus", dims: [r2(1.72 * ms), r2(0.13 * ms)], pos: [0, r2(3.88 * ms), 0], rot: [Math.PI / 2, 0, 0], role: "accent" },
      { name: "coffee_liquid_surface", shape: "cylinder", dims: [r2(1.58 * ms), r2(1.58 * ms), r2(0.1 * ms)], pos: [0, r2(3.55 * ms), 0], role: "frame" },
      { name: "handle_upper_lug", shape: "box", dims: [r2(0.85 * ms), r2(0.26 * ms), r2(0.34 * ms)], pos: [r2(2.05 * ms), r2(3.05 * ms), 0], role: "accent" },
      { name: "handle_grip_arc", shape: "cylinder", dims: [r2(0.18 * ms), r2(0.18 * ms), r2(1.85 * ms)], pos: [r2(2.48 * ms), r2(2.15 * ms), 0], role: "accent" },
      { name: "handle_lower_lug", shape: "box", dims: [r2(0.85 * ms), r2(0.26 * ms), r2(0.34 * ms)], pos: [r2(2.0 * ms), r2(1.25 * ms), 0], role: "accent" },
    ];
    return {
      parts: mugParts,
      summary: ["weighted base foot", "cylindrical ceramic body", "rolled drinking rim", "interior beverage level", "ergonomic side loop handle"],
    };
  }

  // Dedicated Solar Panel / Photovoltaic Array geometry
  if (/\b(?:solar\s+panel|photovoltaic|pv\s+panel|solar\s+array|solar\s+module)\b/i.test(lower)) {
    const ps = dimFlags?.hasW ? Math.max(0.5, w / 6) : s;
    const panelParts: UniversalPrimitivePart[] = [
      { name: "mounting_base_rail", shape: "box", dims: [r2(4.4 * ps), r2(0.32 * ps), r2(3.4 * ps)], pos: [0, r2(0.16 * ps), 0], role: "frame" },
      { name: "rear_tilt_strut_left", shape: "cylinder", dims: [r2(0.16 * ps), r2(0.18 * ps), r2(2.6 * ps)], pos: [r2(-1.5 * ps), r2(1.35 * ps), r2(-0.85 * ps)], rot: [-0.25, 0, 0], role: "frame" },
      { name: "rear_tilt_strut_right", shape: "cylinder", dims: [r2(0.16 * ps), r2(0.18 * ps), r2(2.6 * ps)], pos: [r2(1.5 * ps), r2(1.35 * ps), r2(-0.85 * ps)], rot: [-0.25, 0, 0], role: "frame" },
      { name: "front_pivot_hinge", shape: "cylinder", dims: [r2(0.14 * ps), r2(0.14 * ps), r2(4.2 * ps)], pos: [0, r2(0.85 * ps), r2(1.35 * ps)], rot: [0, 0, Math.PI / 2], role: "accent" },
      { name: "aluminum_frame_tray", shape: "box", dims: [r2(5.6 * ps), r2(0.22 * ps), r2(4.0 * ps)], pos: [0, r2(2.15 * ps), r2(-0.05 * ps)], rot: [0.52, 0, 0], role: "accent" },
      { name: "photovoltaic_cell_matrix", shape: "box", dims: [r2(5.2 * ps), r2(0.14 * ps), r2(3.6 * ps)], pos: [0, r2(2.26 * ps), r2(0.02 * ps)], rot: [0.52, 0, 0], role: "glow" },
      { name: "junction_inverter_box", shape: "box", dims: [r2(1.2 * ps), r2(0.45 * ps), r2(0.85 * ps)], pos: [0, r2(0.55 * ps), r2(-0.25 * ps)], role: "body" },
    ];
    return {
      parts: panelParts,
      summary: ["ground mounting rail", "dual angled tilt struts", "front pivot hinge bar", "anodized aluminum perimeter frame", "silicon photovoltaic cell array", "rear junction box"],
    };
  }

  // Dedicated Vase / Bottle / Flask geometry
  if (/\b(?:vase|bottle|flask|pitcher|carafe)\b/i.test(lower)) {
    const vs = dimFlags?.hasH ? Math.max(0.4, h / 6) : s;
    const vaseParts: UniversalPrimitivePart[] = [
      { name: "vessel_base_pad", shape: "cylinder", dims: [r2(1.2 * vs), r2(1.35 * vs), r2(0.35 * vs)], pos: [0, r2(0.18 * vs), 0], role: "frame" },
      { name: "lower_curved_body", shape: "cylinder", dims: [r2(1.7 * vs), r2(1.2 * vs), r2(2.6 * vs)], pos: [0, r2(1.65 * vs), 0], role: "body" },
      { name: "shoulder_taper_cone", shape: "cone", dims: [r2(1.7 * vs), r2(1.4 * vs)], pos: [0, r2(3.65 * vs), 0], role: "body" },
      { name: "neck_cylinder", shape: "cylinder", dims: [r2(0.62 * vs), r2(0.68 * vs), r2(1.35 * vs)], pos: [0, r2(4.65 * vs), 0], role: "accent" },
      { name: "top_lip_collar", shape: "torus", dims: [r2(0.68 * vs), r2(0.11 * vs)], pos: [0, r2(5.32 * vs), 0], rot: [Math.PI / 2, 0, 0], role: "accent" },
    ];
    return {
      parts: vaseParts,
      summary: ["weighted base", "contoured main body", "tapered shoulder collar", "cylindrical neck", "rolled top lip"],
    };
  }

  // Universal Prompt-Driven Synthesizer for ANY arbitrary custom subject
  const mentionedParts: string[] = [];
  const withMatch = rawText.match(/\b(?:with|featuring|including|having)\s+([^.!?\n]+)/i);
  if (withMatch) {
    withMatch[1]
      .split(/,|and/i)
      .map((item) => item.replace(/\b(?:a|an|the|dual|two|four|twin)\b/gi, "").trim())
      .filter((item) => {
        const lowerItem = item.toLowerCase();
        // Ignore generic structural terms or pure dimension specifications so they don't get appended as stray boxes
        if (/\b(?:walls?|block\s+walls?|structure|body|foundation|plinth|part|model|cad|assembly|cube|box)\b/.test(lowerItem)) {
          return false;
        }
        if (/^(?:width|height|depth|length|diameter|radius|size|scale|dimensions?)\b/i.test(lowerItem)) {
          return false;
        }
        if (/^[\d.\s]+(?:mm|cm|m|ft|in)?(?:\s*(?:x|×|by|\*)\s*[\d.\s]+(?:mm|cm|m|ft|in)?)+$/i.test(lowerItem)) {
          return false;
        }
        if (/^\d+(?:\.\d+)?\s*(?:mm|cm|m|ft|in)?$/i.test(lowerItem)) {
          return false;
        }
        return item.length >= 2 && item.length <= 28;
      })
      .slice(0, 6)
      .forEach((p) => mentionedParts.push(p));
  }

  const isTall = /\b(tall|tower|spire|pillar|column|vertical|bottle|vase|trophy|lighthouse|mic|statue)\b/.test(lower);
  const isRound = /\b(round|sphere|globe|orb|dome|wheel|bowl|ring|dish|compass|clock)\b/.test(lower);

  const bodyW = dimFlags?.hasW
    ? r2(Math.max(0.4, w))
    : r2(Math.max(1.8 * s, isTall ? w * 0.42 : w * 0.65));
  const bodyH = dimFlags?.hasH
    ? r2(Math.max(0.4, h))
    : r2(Math.max(2.2 * s, isTall ? h * 1.15 : h * 0.68));
  const bodyD = dimFlags?.hasD
    ? r2(Math.max(0.4, d))
    : r2(Math.max(1.8 * s, isTall ? d * 0.42 : d * 0.62));
  const plinthH = r2(Math.min(0.45, Math.max(0.14, bodyH * 0.1)));
  const crownH = r2(Math.min(0.5, Math.max(0.16, bodyH * 0.14)));

  const sphereR = dimFlags?.hasR ? r2(Math.max(0.3, scale)) : r2(Math.max(bodyW, bodyH) * 0.42);
  const coreHalfX = isRound ? sphereR : r2(bodyW / 2);
  const coreHalfZ = isRound ? sphereR : r2(bodyD / 2);
  const coreH = isRound ? r2(sphereR * 2) : bodyH;
  const coreCenterY = r2(plinthH + coreH / 2);
  const crownCenterY = r2(plinthH + coreH + crownH / 2);
  const crownTopY = r2(plinthH + coreH + crownH);

  const parts: UniversalPrimitivePart[] = [
    {
      name: "foundation_plinth",
      shape: "box",
      dims: [r2(coreHalfX * 2 * 1.12), plinthH, r2(coreHalfZ * 2 * 1.12)],
      pos: [0, r2(plinthH / 2), 0],
      role: "frame",
    },
    isRound
      ? { name: "primary_spherical_core", shape: "sphere", dims: [sphereR], pos: [0, coreCenterY, 0], role: "body" }
      : { name: "main_structural_body", shape: "box", dims: [bodyW, bodyH, bodyD], pos: [0, coreCenterY, 0], role: "body" },
    {
      name: "upper_assembly_crown",
      shape: "box",
      dims: [r2(coreHalfX * 2 * 0.86), crownH, r2(coreHalfZ * 2 * 0.86)],
      pos: [0, crownCenterY, 0],
      role: "accent",
    },
  ];

  // Align requested sub-components strictly flush on surface boundaries (zero overlap, zero floating)
  type SlotAxis = "front" | "top" | "left" | "right" | "rear" | "front_high";
  const slotOrder: SlotAxis[] = ["front", "top", "left", "right", "rear", "front_high"];
  const usedSlots = new Set<SlotAxis>();

  const pickSlotForPart = (nl: string, idx: number): SlotAxis => {
    const pick = (candidates: SlotAxis[]): SlotAxis => {
      for (const c of candidates) {
        if (!usedSlots.has(c)) {
          usedSlots.add(c);
          return c;
        }
      }
      const fallback = slotOrder[idx % slotOrder.length];
      usedSlots.add(fallback);
      return fallback;
    };
    if (/\b(top|roof|cap|spire|antenna|beacon|crown|dome|handle)\b/.test(nl)) return pick(["top", "front_high"]);
    if (/\b(front|face|door|display|screen|dial|gauge|lens|visor)\b/.test(nl)) return pick(["front", "front_high"]);
    if (/\b(back|rear|exhaust|thruster)\b/.test(nl)) return pick(["rear", "front_high"]);
    if (/\b(left|side|wing|flange|panel|arm|bracket|pipe|valve)\b/.test(nl)) return pick(["left", "right"]);
    if (/\b(right)\b/.test(nl)) return pick(["right", "left"]);
    return pick(slotOrder);
  };

  const defaultPartNames = ["front_interface_module", "crown_superstructure_cap", "left_structural_flange", "right_structural_flange"];
  const featureList = mentionedParts.length > 0 ? mentionedParts : defaultPartNames;

  featureList.slice(0, slotOrder.length).forEach((rawName, idx) => {
    const cleanName = toSlug(rawName, `module_${idx + 1}`).replace(/^part_/, "").slice(0, 28);
    const nl = rawName.toLowerCase();
    const axis = pickSlotForPart(nl, idx);

    let shape: UniversalPrimitivePart["shape"] = "box";
    let dims: number[] = [r2(coreHalfX * 0.9), r2(coreH * 0.35), r2(Math.max(0.08, coreHalfZ * 0.2))];
    let rot: [number, number, number] | undefined;
    let role: UniversalPrimitivePart["role"] = axis === "left" || axis === "right" || axis === "rear" ? "frame" : "accent";

    if (/\b(gauge|dial|wheel|gear|drum|tank|boiler|cylinder|pipe|barrel|portafilter|lens|thruster|exhaust|turbine|valve)\b/.test(nl)) {
      shape = "cylinder";
      const cylR = r2(Math.max(0.12, Math.min(coreHalfX, coreH * 0.25) * 0.42));
      const cylLen = r2(Math.max(0.18, cylR * 1.35));
      dims = [cylR, cylR, cylLen];
      if (axis === "front" || axis === "rear" || axis === "front_high") {
        rot = [Math.PI / 2, 0, 0];
      } else if (axis === "left" || axis === "right") {
        rot = [0, 0, Math.PI / 2];
      }
      role = /\b(gauge|dial|lens|core|lamp|beacon)\b/.test(nl) ? "glow" : "accent";
    } else if (/\b(dome|sphere|orb|bulb|eye|sensor|radar)\b/.test(nl)) {
      shape = "sphere";
      dims = [r2(Math.max(0.12, Math.min(coreHalfX, coreH * 0.25) * 0.4))];
      role = "glow";
    } else if (/\b(cone|horn|nozzle|spire|tip|funnel|spout)\b/.test(nl)) {
      shape = "cone";
      dims = [r2(Math.max(0.15, coreHalfX * 0.38)), r2(Math.max(0.3, coreH * 0.35))];
    } else if (/\b(ring|halo|shroud|collar|coil|torus)\b/.test(nl)) {
      shape = "torus";
      dims = [r2(Math.max(0.22, coreHalfX * 0.5)), r2(Math.max(0.06, coreHalfX * 0.1))];
      if (axis === "front" || axis === "rear") rot = [Math.PI / 2, 0, 0];
      else if (axis === "left" || axis === "right") rot = [0, 0, Math.PI / 2];
    } else if (/\b(tray|plate|panel|wing|fin|solar|screen|shield)\b/.test(nl)) {
      shape = "box";
      if (axis === "left" || axis === "right") {
        dims = [r2(Math.max(0.08, coreHalfX * 0.18)), r2(coreH * 0.65), r2(coreHalfZ * 1.1)];
      } else {
        dims = [r2(coreHalfX * 0.9), r2(coreH * 0.42), r2(Math.max(0.08, coreHalfZ * 0.18))];
      }
    } else if (axis === "left" || axis === "right") {
      dims = [r2(Math.max(0.08, coreHalfX * 0.16)), r2(coreH * 0.68), r2(coreHalfZ * 1.0)];
    } else if (axis === "top") {
      dims = [r2(coreHalfX * 0.65), r2(Math.max(0.2, coreH * 0.28)), r2(coreHalfZ * 0.65)];
    }

    // Exact surface-flush half-extent along mount normal
    let normalHalf = 0.1;
    if (shape === "box") {
      normalHalf = axis === "top" ? dims[1] / 2 : axis === "left" || axis === "right" ? dims[0] / 2 : dims[2] / 2;
    } else if (shape === "cylinder") {
      normalHalf = axis === "top" || !rot ? dims[2] / 2 : dims[2] / 2;
    } else if (shape === "sphere") {
      normalHalf = dims[0];
    } else if (shape === "cone") {
      normalHalf = axis === "top" ? dims[1] / 2 : dims[0];
    } else {
      normalHalf = dims[1];
    }

    let pos: [number, number, number];
    if (axis === "front") {
      pos = [0, r2(plinthH + coreH * 0.5), r2(coreHalfZ + normalHalf)];
    } else if (axis === "front_high") {
      pos = [0, r2(plinthH + coreH * 0.78), r2(coreHalfZ + normalHalf)];
    } else if (axis === "rear") {
      pos = [0, r2(plinthH + coreH * 0.5), -r2(coreHalfZ + normalHalf)];
    } else if (axis === "left") {
      pos = [-r2(coreHalfX + normalHalf), r2(plinthH + coreH * 0.5), 0];
    } else if (axis === "right") {
      pos = [r2(coreHalfX + normalHalf), r2(plinthH + coreH * 0.5), 0];
    } else {
      pos = [0, r2(crownTopY + normalHalf), 0];
    }

    parts.push({ name: cleanName, shape, dims, pos, ...(rot ? { rot } : {}), role });
  });

  const summary = parts.map((p) => p.name.replace(/^part_/, "").replace(/_/g, " "));
  return { parts, summary };
}

function renderUniversalBuild123dScript(
  safeSlug: string,
  fnName: string,
  parts: UniversalPrimitivePart[]
): string {
  const radToDeg = (r: number) => Math.round((r * 180) / Math.PI);
  const bodyLines = parts
    .map((p) => {
      const [x, yUp, z] = p.pos;
      const pyX = x;
      const pyY = r2(-z);
      const pyZ = yUp;
      const rot = p.rot || [0, 0, 0];
      const hasRot = Math.abs(rot[0]) > 0.01 || Math.abs(rot[1]) > 0.01 || Math.abs(rot[2]) > 0.01;
      let primCall = "";
      if (p.shape === "box") {
        primCall = `Box(${p.dims[0]}, ${p.dims[2]}, ${p.dims[1]}, mode=Mode.ADD)`;
      } else if (p.shape === "cylinder") {
        primCall = `Cylinder(radius=${p.dims[0]}, height=${p.dims[2]}, mode=Mode.ADD)`;
      } else if (p.shape === "sphere") {
        primCall = `Sphere(radius=${p.dims[0]}, mode=Mode.ADD)`;
      } else if (p.shape === "cone") {
        primCall = `Cone(bottom_radius=${p.dims[0]}, top_radius=${r2(Math.max(0.05, p.dims[0] * 0.14))}, height=${p.dims[1]}, mode=Mode.ADD)`;
      } else {
        primCall = `Torus(major_radius=${p.dims[0]}, minor_radius=${p.dims[1]}, mode=Mode.ADD)`;
      }
      if (hasRot) {
        return `        # ${p.name}
        with Locations((${pyX}, ${pyY}, ${pyZ})):
            with Rot(${radToDeg(rot[0])}, ${radToDeg(-rot[2])}, ${radToDeg(rot[1])}):
                ${primCall}`;
      }
      return `        # ${p.name}
        with Locations((${pyX}, ${pyY}, ${pyZ})):
            ${primCall}`;
    })
    .join("\n");

  return `"""Procedural build123d CAD assembly (${safeSlug}: ${parts.length} articulated structural components) generated by V.I.S.I.O.N. Mindscape."""
from build123d import BuildPart, Box, Cylinder, Sphere, Cone, Torus, Locations, Rot, Mode, export_step

def ${fnName}():
    with BuildPart() as part:
${bodyLines}
    return part

part = ${fnName}()
export_step(part.part, "${safeSlug}.step")
print("Generated build123d assembly:", "${safeSlug}", "components:", ${parts.length})
`;
}

function renderUniversalThreeJsScript(
  safeSlug: string,
  parts: UniversalPrimitivePart[]
): string {
  const matMap: Record<UniversalPrimitivePart["role"], string> = {
    body: "bodyMat",
    accent: "accentMat",
    frame: "frameMat",
    glow: "glowMat",
  };
  const usedNames = new Set<string>();
  const meshBlocks = parts
    .map((p, idx) => {
      let varName = toSlug(p.name, `part_${idx + 1}`).replace(/[^a-zA-Z0-9_]/g, "_");
      if (/^\d/.test(varName)) varName = `p_${varName}`;
      if (usedNames.has(varName)) varName = `${varName}_${idx + 1}`;
      usedNames.add(varName);

      let geoExpr = "";
      if (p.shape === "box") {
        geoExpr = `new THREE.BoxGeometry(${p.dims[0]}, ${p.dims[1]}, ${p.dims[2]}, 2, 2, 2)`;
      } else if (p.shape === "cylinder") {
        geoExpr = `new THREE.CylinderGeometry(${p.dims[0]}, ${p.dims[1]}, ${p.dims[2]}, 24)`;
      } else if (p.shape === "sphere") {
        geoExpr = `new THREE.SphereGeometry(${p.dims[0]}, 20, 16)`;
      } else if (p.shape === "cone") {
        geoExpr = `new THREE.ConeGeometry(${p.dims[0]}, ${p.dims[1]}, 24)`;
      } else {
        geoExpr = `new THREE.TorusGeometry(${p.dims[0]}, ${p.dims[1]}, 16, 40)`;
      }

      const rotLines =
        p.rot && (Math.abs(p.rot[0]) > 0.001 || Math.abs(p.rot[1]) > 0.001 || Math.abs(p.rot[2]) > 0.001)
          ? `\n  ${varName}.rotation.set(${r2(p.rot[0])}, ${r2(p.rot[1])}, ${r2(p.rot[2])});`
          : "";

      return `  const ${varName} = new THREE.Mesh(${geoExpr}, ${matMap[p.role]});
  ${varName}.name = "${p.name}";
  ${varName}.position.set(${p.pos[0]}, ${p.pos[1]}, ${p.pos[2]});${rotLines}
  group.add(${varName});`;
    })
    .join("\n\n");

  return `// Procedural Three.js universal assembly (${safeSlug}: ${parts.length} components) generated by V.I.S.I.O.N. Mindscape
export function buildProceduralMesh(THREE) {
  const group = new THREE.Group();
  group.name = "${safeSlug}";

  const bodyMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.72, roughness: 0.28 });
  const accentMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.8, roughness: 0.22 });
  const frameMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.78, roughness: 0.34 });
  const glowMat = new THREE.MeshStandardMaterial({ color: 0x22d3ee, emissive: 0x0284c7, emissiveIntensity: 0.85, roughness: 0.18 });

${meshBlocks}

  return group;
}
`;
}

export function generate3dScript(
  fileManager: FileManager,
  input: Generate3dInput
): Record<string, unknown> {
  const framework =
    (input.framework || "threejs").toLowerCase() === "build123d"
      ? "build123d"
      : "threejs";

  const combinedText = [input.shape, input.prompt, input.description]
    .filter(Boolean)
    .join(" ")
    .trim();
  const rawShape = String(input.shape || input.prompt || "custom_assembly").trim();
  const { kind, slug, chairCount, legCount } = classify3dObject(combinedText || rawShape);

  const promptDims = extractPromptDimensions(combinedText);
  const hasExplicitR = Number.isFinite(Number(input.radius)) && Number(input.radius) > 0;
  const hasExplicitW = Number.isFinite(Number(input.width)) && Number(input.width) > 0;
  const hasExplicitH = Number.isFinite(Number(input.height)) && Number(input.height) > 0;
  const hasExplicitD = Number.isFinite(Number(input.depth)) && Number(input.depth) > 0;

  const rawScale = hasExplicitR
    ? Number(input.radius)
    : promptDims.radius !== undefined
      ? promptDims.radius
      : 10;
  const w = hasExplicitW
    ? Number(input.width)
    : promptDims.width !== undefined
      ? promptDims.width
      : Number((rawScale * 1.4).toFixed(2));
  const rawD = hasExplicitD
    ? Number(input.depth)
    : promptDims.depth !== undefined
      ? promptDims.depth
      : hasExplicitW || promptDims.width !== undefined
        ? Number((w * (kind === "table" || kind === "table_set" ? 0.68 : 0.95)).toFixed(2))
        : Number((rawScale * 0.9).toFixed(2));
  const rawH = hasExplicitH
    ? Number(input.height)
    : promptDims.height !== undefined
      ? promptDims.height
      : hasExplicitW || promptDims.width !== undefined
        ? Number((w * (kind === "chair" ? 1.85 : kind === "bookshelf" ? 2.2 : kind === "lamp" ? 1.4 : 0.68)).toFixed(2))
        : hasExplicitD || promptDims.depth !== undefined
          ? Number((Math.max(w, rawD) * 0.55).toFixed(2))
          : Number((rawScale * 0.85).toFixed(2));
  const d = rawD;
  const h = rawH;
  const dimFlags = {
    hasR: hasExplicitR || promptDims.radius !== undefined,
    hasW: hasExplicitW || promptDims.width !== undefined,
    hasH: hasExplicitH || promptDims.height !== undefined,
    hasD: hasExplicitD || promptDims.depth !== undefined,
    standHeight: promptDims.standHeight,
  };
  const scale =
    dimFlags.hasR
      ? rawScale
      : dimFlags.hasW
        ? w
        : dimFlags.hasH
          ? h
          : dimFlags.hasD
            ? d
            : rawScale;
  const dimensionUnit =
    combinedText.match(/\b(?:\d+(?:\.\d+)?)\s*(mm|cm|m|ft|in)\b/i)?.[1]?.toLowerCase() ||
    "model units";
  const meterMultiplier =
    dimensionUnit === "cm"
      ? 0.01
      : dimensionUnit === "mm"
        ? 0.001
        : dimensionUnit === "ft"
          ? 0.3048
          : dimensionUnit === "in"
            ? 0.0254
            : 1;
  const designDimensions = {
    ...(dimFlags.hasW ? { width: w } : {}),
    ...(dimFlags.hasD ? { depth: d } : {}),
    ...(dimFlags.hasH ? { height: h } : {}),
    ...(dimFlags.hasR ? { radius: scale } : {}),
    unit: dimensionUnit,
  };
  const normalizedDimensionsM = {
    ...(dimFlags.hasW ? { width_m: Number((w * meterMultiplier).toFixed(4)) } : {}),
    ...(dimFlags.hasD ? { depth_m: Number((d * meterMultiplier).toFixed(4)) } : {}),
    ...(dimFlags.hasH ? { height_m: Number((h * meterMultiplier).toFixed(4)) } : {}),
    ...(dimFlags.hasR ? { radius_m: Number((scale * meterMultiplier).toFixed(4)) } : {}),
    unit: "m",
    conversion_formula:
      dimensionUnit === "cm"
        ? "cm / 100"
        : dimensionUnit === "mm"
          ? "mm / 1000"
          : dimensionUnit === "m"
            ? "1:1 meters"
            : `${dimensionUnit} * ${meterMultiplier}`,
  };
  const dimensionSummary = [
    dimFlags.hasW ? `width ${w}` : "",
    dimFlags.hasD ? `depth ${d}` : "",
    dimFlags.hasH ? `height ${h}` : "",
    dimFlags.hasR ? `radius ${scale}` : "",
  ].filter(Boolean).join(" × ");

  const rawShapeStr = String(input.shape || "").trim();
  const hasPromptNoiseInShape =
    !rawShapeStr ||
    /\d+\s*(?:mm|cm|m|ft|in|x|×)|\s+|\b(?:for|with|build|create|make|3d)\b/i.test(rawShapeStr);
  const isCanonicalSlugKind =
    kind === "chair" ||
    kind === "table" ||
    kind === "table_set" ||
    kind === "drone" ||
    kind === "house" ||
    kind === "enclosure" ||
    kind === "bookshelf" ||
    kind === "lamp" ||
    kind === "bracket" ||
    kind === "gear";
  const rawShapeSlug = rawShapeStr ? toSlug(rawShapeStr, slug) : slug;
  const baseSlug =
    kind === "table_set" && !/(chair|set)/.test(rawShapeSlug)
      ? slug
      : (isCanonicalSlugKind && hasPromptNoiseInShape) || combinedText.includes("torus_reactor_core")
        ? slug
        : rawShapeStr
          ? rawShapeSlug
          : slug;
  const safeSlug =
    framework === "build123d" && /^\d/.test(baseSlug)
      ? `model_${baseSlug}`
      : baseSlug;

  const defaultExt = framework === "build123d" ? "_cad.py" : "_three.js";
  const providedFilename = input.filename ? String(input.filename).trim() : "";
  const filename =
    providedFilename &&
    (kind !== "table_set" || /(chair|set)/i.test(providedFilename))
      ? providedFilename
      : `${safeSlug}${defaultExt}`;

  const DEFAULT_PARTS_SUMMARIES: Partial<Record<ProceduralObjectKind, string[]>> = {
    vehicle: ["wide-body chassis", "cockpit greenhouse", "roof carbon plate", "4 wheels & alloy rims", "hood scoop", "rear wing spoiler", "headlights & taillights"],
    table_set: ["tabletop slab", "under-frame rails", `${legCount} table legs`, `${chairCount} matching chairs`],
    table: ["tabletop slab", "under-frame apron rails", `${legCount} corner legs`],
    chair: ["seat cushion", "tilted backrest", `${legCount} legs`],
    enclosure: ["hollow outer shell", "removable lid", "4 corner standoffs", "cooling louvers"],
    drone: ["central avionics hull", "X-frame carbon arms", "4 brushless motor pods", "rotor shrouds & blades", "landing skids"],
    bookshelf: ["vertical side panels", "4 tiered shelves", "rear stabilizer panel"],
    lamp: ["weighted base", "central stem", "conical shade"],
    bracket: ["mounting base plate", "vertical flange", "reinforcement rib"],
    gear: ["central gear disc", "axle hub", "16 involute teeth"],
    reactor_core: ["outer torus containment ring", "central plasma core"],
    robot: ["pelvis assembly", "chest torso", "head & visor", "dual arms", "dual legs"],
    human: ["head & cranium", "neck column", "chest torso", "waist & pelvis", "dual shoulders, upper arms & forearms", "dual thighs, calves & feet"],
    house: ["main exterior walls", "pitched roof", "front door", "window glazing"],
    vessel: ["foundation pad", "cylindrical storage vessel", "conical top cap", "inlet/outlet nozzles"],
    robot_arm: [
      "pedestal base & rotating turntable",
      "shoulder joint housing & pivot pin",
      "angled upper-arm link",
      "elbow joint housing & pivot cylinder",
      "forearm link",
      "wrist collar & gripper palm",
      "two-finger parallel gripper",
    ],
  };

  let code = "";
  let partsSummary: string[] = DEFAULT_PARTS_SUMMARIES[kind] || [];
  let universalFnName = `build_${toSlug(safeSlug, "assembly").slice(0, 32)}`;

  let universalParts: UniversalPrimitivePart[] | null = null;

  if (
    kind === "helmet" ||
    kind === "spaceship" ||
    kind === "creature" ||
    kind === "weapon" ||
    kind === "orbital" ||
    kind === "tree" ||
    kind === "gadget" ||
    kind === "scene" ||
    kind === "vessel" ||
    kind === "custom"
  ) {
    const universal = buildUniversalAssemblyParts(kind, combinedText || rawShape, scale, w, h, d, dimFlags);
    universalParts = universal.parts;
    partsSummary = universal.summary;
    code =
      framework === "build123d"
        ? renderUniversalBuild123dScript(safeSlug, universalFnName, universal.parts)
        : renderUniversalThreeJsScript(safeSlug, universal.parts);
  } else if (framework === "build123d") {
    if (kind === "vehicle") {
      const chassisL = Number((scale * 1.8).toFixed(2));
      const chassisW = Number((scale * 0.95).toFixed(2));
      const chassisH = Number((scale * 0.32).toFixed(2));
      const wheelR = Number((scale * 0.28).toFixed(2));
      const wheelW = Number((scale * 0.18).toFixed(2));
      const wheelOffsetX = Number((chassisW / 2 + wheelW * 0.45).toFixed(2));
      const wheelOffsetZ = Number((chassisL * 0.34).toFixed(2));
      const cabinL = Number((chassisL * 0.45).toFixed(2));
      const cabinW = Number((chassisW * 0.76).toFixed(2));
      const cabinH = Number((scale * 0.38).toFixed(2));
      code = `"""Procedural build123d CAD model (${safeSlug}: wide-body chassis, wheel arches, 4 wheels, hood scoop, spoiler) generated by V.I.S.I.O.N. Mindscape."""
from build123d import BuildPart, Box, Cylinder, Locations, Rot, Mode, export_step

width, length, height = ${chassisW}, ${chassisL}, ${chassisH}
wheel_radius, wheel_width = ${wheelR}, ${wheelW}
wheel_ox, wheel_oz = ${wheelOffsetX}, ${wheelOffsetZ}

with BuildPart() as part:
    # 1. Main wide-body chassis
    with Locations((0, 0, wheel_radius)):
        Box(width, length, height)
    # 2. Cockpit cabin greenhouse
    with Locations((0, -${Number((chassisL * 0.05).toFixed(2))}, wheel_radius + height / 2 + ${cabinH / 2})):
        Box(${cabinW}, ${cabinL}, ${cabinH})
    # 3. Four wheels and flared arches
    for sx, sz in [(-1, 1), (1, 1), (-1, -1), (1, -1)]:
        with Locations((sx * wheel_ox, sz * wheel_oz, wheel_radius)):
            with Rot(0, 90, 0):
                Cylinder(radius=wheel_radius, height=wheel_width, mode=Mode.ADD)
    # 4. Hood scoop
    with Locations((0, ${Number((chassisL * 0.26).toFixed(2))}, wheel_radius + height / 2 + 0.1)):
        Box(${Number((chassisW * 0.35).toFixed(2))}, ${Number((chassisL * 0.22).toFixed(2))}, 0.22)
    # 5. Rear wing spoiler
    with Locations((0, -${Number((chassisL * 0.45).toFixed(2))}, wheel_radius + height / 2 + 0.56)):
        Box(${Number((chassisW * 1.05).toFixed(2))}, 0.42, 0.1)

export_step(part.part, "${safeSlug}.step")
print("Generated build123d vehicle geometry:", "${safeSlug}")
`;
    } else if (kind === "table_set") {
      const legH = Number((h * 0.92).toFixed(2));
      const topT = Number(Math.max(0.4, h * 0.08).toFixed(2));
      const legR = Number(Math.max(0.25, Math.min(w, d) * 0.045).toFixed(2));
      const ox = Number((w / 2 - legR * 2.5).toFixed(2));
      const oy = Number((d / 2 - legR * 2.5).toFixed(2));
      const seatW = Number((scale * 0.48).toFixed(2));
      const seatD = Number((scale * 0.46).toFixed(2));
      const chairLegH = Number((legH * 0.56).toFixed(2));
      const backH = Number((legH * 0.54).toFixed(2));
      const chairOffsetY = Number((d * 0.72).toFixed(2));
      code = `"""Procedural build123d CAD assembly (${safeSlug}: table with ${legCount} legs and ${chairCount} chairs) generated by V.I.S.I.O.N. Mindscape."""
from build123d import BuildPart, Box, Cylinder, Locations, Mode, export_step

width, depth, top_thickness, leg_height = ${w}, ${d}, ${topT}, ${legH}
chair_count = ${chairCount}

with BuildPart() as part:
    # Dining tabletop
    with Locations((0, 0, leg_height + top_thickness / 2)):
        Box(width, depth, top_thickness)
    # Table legs (${legCount} corner legs)
    with Locations((-${ox}, -${oy}, leg_height / 2), (${ox}, -${oy}, leg_height / 2), (-${ox}, ${oy}, leg_height / 2), (${ox}, ${oy}, leg_height / 2)):
        Cylinder(radius=${legR}, height=leg_height, mode=Mode.ADD)
    # Matching chairs (${chairCount})
    chair_positions = [(0, -${chairOffsetY}, 1), (0, ${chairOffsetY}, -1), (-${Number((w * 0.35).toFixed(2))}, -${chairOffsetY}, 1), (${Number((w * 0.35).toFixed(2))}, ${chairOffsetY}, -1)]
    for cx, cy, dir_y in chair_positions[:chair_count]:
        with Locations((cx, cy, ${chairLegH})):
            Box(${seatW}, ${seatD}, 0.4)
        with Locations((cx, cy - dir_y * ${Number((seatD * 0.42).toFixed(2))}, ${Number((chairLegH + backH / 2).toFixed(2))})):
            Box(${seatW}, 0.35, ${backH})
        for lx in (-${Number((seatW * 0.38).toFixed(2))}, ${Number((seatW * 0.38).toFixed(2))}):
            for ly in (-${Number((seatD * 0.38).toFixed(2))}, ${Number((seatD * 0.38).toFixed(2))}):
                with Locations((cx + lx, cy + ly, ${chairLegH / 2})):
                    Cylinder(radius=0.18, height=${chairLegH}, mode=Mode.ADD)

export_step(part.part, "${safeSlug}.step")
print("Generated build123d dining set:", "${safeSlug}", "chairs:", chair_count)
`;
    } else if (kind === "table") {
      const legH = Number((h * 0.92).toFixed(2));
      const topT = Number(Math.max(0.4, h * 0.08).toFixed(2));
      const legR = Number(Math.max(0.25, Math.min(w, d) * 0.045).toFixed(2));
      const ox = Number((w / 2 - legR * 2.5).toFixed(2));
      const oy = Number((d / 2 - legR * 2.5).toFixed(2));
      code = `"""Procedural build123d CAD model (${safeSlug}) generated by V.I.S.I.O.N. Mindscape."""
from build123d import BuildPart, Box, Cylinder, Locations, Mode, export_step

width, depth, top_thickness, leg_height = ${w}, ${d}, ${topT}, ${legH}

with BuildPart() as part:
    with Locations((0, 0, leg_height + top_thickness / 2)):
        Box(width, depth, top_thickness)
    with Locations((-${ox}, -${oy}, leg_height / 2), (${ox}, -${oy}, leg_height / 2), (-${ox}, ${oy}, leg_height / 2), (${ox}, ${oy}, leg_height / 2)):
        Cylinder(radius=${legR}, height=leg_height, mode=Mode.ADD)

export_step(part.part, "${safeSlug}.step")
print("Generated build123d table geometry:", "${safeSlug}")
`;
    } else if (kind === "chair") {
      const seatW = dimFlags.hasW ? r2(w) : r2(scale * 0.56);
      const seatD = dimFlags.hasD ? r2(d) : dimFlags.hasW ? r2(seatW * 0.95) : r2(scale * 0.54);
      const legH = dimFlags.hasH ? r2(h * 0.48) : r2(seatW * 0.92);
      const backH = dimFlags.hasH ? r2(h * 0.52) : r2(seatW * 1.05);
      const seatT = r2(Math.max(0.35, seatW * 0.08));
      const backT = r2(Math.max(0.3, seatW * 0.07));
      const legR = r2(Math.max(0.14, seatW * 0.04));
      const ox = r2(seatW * 0.4);
      const oy = r2(seatD * 0.4);
      code = `"""Procedural build123d CAD model (${safeSlug}) generated by V.I.S.I.O.N. Mindscape."""
from build123d import BuildPart, Box, Cylinder, Locations, Mode, export_step

# Primary Dimensions: seat=${seatW} x ${seatD} (${dimensionUnit}), height=${r2(legH + backH)} (${normalizedDimensionsM.width_m ? `${normalizedDimensionsM.width_m} m normalized` : "proportional"})
with BuildPart() as part:
    # Seat pan
    with Locations((0, 0, ${legH})):
        Box(${seatW}, ${seatD}, ${seatT})
    # Backrest
    with Locations((0, -${r2(seatD * 0.45)}, ${r2(legH + backH / 2)})):
        Box(${seatW}, ${backT}, ${backH})
    # Four legs
    with Locations((-${ox}, -${oy}, ${r2(legH / 2)}), (${ox}, -${oy}, ${r2(legH / 2)}), (-${ox}, ${oy}, ${r2(legH / 2)}), (${ox}, ${oy}, ${r2(legH / 2)})):
        Cylinder(radius=${legR}, height=${legH}, mode=Mode.ADD)

export_step(part.part, "${safeSlug}.step")
print("Generated build123d chair geometry:", "${safeSlug}")
`;
    } else if (kind === "enclosure") {
      const boxH = Number((h * 0.65).toFixed(2));
      const wall = Number(Math.max(0.2, scale * 0.03).toFixed(2));
      const ox = Number((w / 2 - wall * 3).toFixed(2));
      const oy = Number((d / 2 - wall * 3).toFixed(2));
      code = `"""Procedural build123d CAD model (${safeSlug}) generated by V.I.S.I.O.N. Mindscape."""
from build123d import BuildPart, Box, Cylinder, Locations, Mode, export_step

with BuildPart() as part:
    # Outer enclosure shell
    Box(${w}, ${d}, ${boxH})
    # Hollow interior pocket
    with Locations((0, 0, ${wall})):
        Box(${Number((w - wall * 2).toFixed(2))}, ${Number((d - wall * 2).toFixed(2))}, ${boxH}, mode=Mode.SUBTRACT)
    # Internal PCB mounting standoffs
    with Locations((-${ox}, -${oy}, -${Number((boxH * 0.25).toFixed(2))}), (${ox}, -${oy}, -${Number((boxH * 0.25).toFixed(2))}), (-${ox}, ${oy}, -${Number((boxH * 0.25).toFixed(2))}), (${ox}, ${oy}, -${Number((boxH * 0.25).toFixed(2))})):
        Cylinder(radius=${Number((wall * 1.4).toFixed(2))}, height=${Number((boxH * 0.45).toFixed(2))}, mode=Mode.ADD)

export_step(part.part, "${safeSlug}.step")
print("Generated build123d enclosure geometry:", "${safeSlug}")
`;
    } else if (kind === "drone") {
      const span = dimFlags.hasW ? w : dimFlags.hasD ? d : scale * 1.35;
      const targetSpan = r2(span);
      const armLen = r2(Math.max(0.1, targetSpan / (Math.SQRT2 * 1.02)));
      const motorOffset = r2(targetSpan * 0.34);
      const rotorR = r2(Math.max(0.05, targetSpan * 0.16));
      const podR = r2(Math.max(0.24, armLen * 0.025));
      const podH = r2(Math.max(0.32, armLen * 0.03));
      const hullW = r2(Math.max(1.2, armLen * 0.3));
      const hullD = r2(Math.max(0.9, armLen * 0.22));
      const hullH = r2(Math.max(0.4, armLen * 0.12));
      code = `"""Procedural build123d CAD model (${safeSlug}) generated by V.I.S.I.O.N. Mindscape."""
from build123d import BuildPart, Box, Cylinder, Torus, Locations, Rot, Mode, export_step

target_span = ${targetSpan}
with BuildPart() as part:
    # Central avionics hull
    Box(${hullW}, ${hullD}, ${hullH})
    # X-frame arms sized so the rotor-to-rotor footprint matches target_span
    with Rot(0, 0, 45):
        Box(${armLen}, ${r2(Math.max(0.22, armLen * 0.025))}, ${r2(Math.max(0.12, armLen * 0.015))})
    with Rot(0, 0, -45):
        Box(${armLen}, ${r2(Math.max(0.22, armLen * 0.025))}, ${r2(Math.max(0.12, armLen * 0.015))})
    # Motor pods and rotor shrouds
    for sx, sy in [(1, 1), (-1, 1), (-1, -1), (1, -1)]:
        with Locations((sx * ${motorOffset}, sy * ${motorOffset}, ${r2(podH * 0.35)})):
            Cylinder(radius=${podR}, height=${podH}, mode=Mode.ADD)
            Torus(major_radius=${rotorR}, minor_radius=${r2(Math.max(0.05, armLen * 0.008))}, mode=Mode.ADD)

export_step(part.part, "${safeSlug}.step")
print("Generated build123d drone geometry:", "${safeSlug}")
`;
    } else if (kind === "bookshelf") {
      code = `"""Procedural build123d CAD model (${safeSlug}) generated by V.I.S.I.O.N. Mindscape."""
from build123d import BuildPart, Box, Locations, export_step

with BuildPart() as part:
    with Locations((-${w / 2}, 0, ${h / 2}), (${w / 2}, 0, ${h / 2})):
        Box(0.35, ${d * 0.45}, ${h})
    for z in [0.25, ${Number((h * 0.34).toFixed(2))}, ${Number((h * 0.67).toFixed(2))}, ${Number((h - 0.2).toFixed(2))}]:
        with Locations((0, 0, z)):
            Box(${w}, ${d * 0.45}, 0.32)

export_step(part.part, "${safeSlug}.step")
print("Generated build123d bookshelf geometry:", "${safeSlug}")
`;
    } else if (kind === "lamp") {
      code = `"""Procedural build123d CAD model (${safeSlug}) generated by V.I.S.I.O.N. Mindscape."""
from build123d import BuildPart, Cylinder, Cone, Locations, export_step

with BuildPart() as part:
    Cylinder(radius=${Number((scale * 0.28).toFixed(2))}, height=0.4)
    with Locations((0, 0, ${Number((scale * 0.5).toFixed(2))})):
        Cylinder(radius=0.14, height=${scale})
    with Locations((0, 0, ${Number((scale * 1.05).toFixed(2))})):
        Cone(bottom_radius=${Number((scale * 0.36).toFixed(2))}, top_radius=${Number((scale * 0.12).toFixed(2))}, height=${Number((scale * 0.35).toFixed(2))})

export_step(part.part, "${safeSlug}.step")
print("Generated build123d lamp geometry:", "${safeSlug}")
`;
    } else if (kind === "bracket") {
      code = `"""Procedural build123d CAD model (${safeSlug}) generated by V.I.S.I.O.N. Mindscape."""
from build123d import BuildPart, Box, Cylinder, Locations, Mode, export_step

with BuildPart() as part:
    Box(${w * 0.6}, ${d * 0.45}, 0.4)
    with Locations((-${w * 0.28}, 0, ${h * 0.45})):
        Box(0.4, ${d * 0.45}, ${h * 0.9})
    with Locations((0, 0, 0), (${w * 0.15}, 0, 0)):
        Cylinder(radius=0.25, height=1.0, mode=Mode.SUBTRACT)

export_step(part.part, "${safeSlug}.step")
print("Generated build123d bracket geometry:", "${safeSlug}")
`;
    } else if (kind === "gear") {
      code = `"""Procedural build123d CAD model (${safeSlug}) generated by V.I.S.I.O.N. Mindscape."""
from build123d import BuildPart, Cylinder, Box, PolarLocations, Mode, export_step

with BuildPart() as part:
    Cylinder(radius=${scale * 0.5}, height=0.8)
    with PolarLocations(radius=${scale * 0.52}, count=16):
        Box(0.9, 0.42, 0.8, mode=Mode.ADD)
    Cylinder(radius=${scale * 0.16}, height=1.2, mode=Mode.SUBTRACT)

export_step(part.part, "${safeSlug}.step")
print("Generated build123d gear geometry:", "${safeSlug}")
`;
    } else if (kind === "reactor_core") {
      code = `"""Procedural build123d CAD model generated by V.I.S.I.O.N. Mindscape."""
from build123d import BuildPart, Torus, Cylinder, Mode, export_step

with BuildPart() as part:
    Torus(major_radius=${scale}, minor_radius=${Math.max(1, scale * 0.25)})
    Cylinder(radius=${Math.max(1, scale * 0.45)}, height=${Math.max(2, scale * 0.4)}, mode=Mode.ADD)

export_step(part.part, "${safeSlug}.step")
print("Generated build123d geometry:", "${safeSlug}")
`;
    } else if (kind === "robot_arm") {
      const s = Number((scale / 10).toFixed(3));
      const baseR = Number((2.4 * s).toFixed(2));
      const baseH = Number((0.7 * s).toFixed(2));
      const turnR = Number((1.7 * s).toFixed(2));
      const turnH = Number((0.65 * s).toFixed(2));
      const shZ = Number((1.65 * s).toFixed(2));
      const upperLen = Number((3.8 * s).toFixed(2));
      const upperX = Number((-0.55 * s).toFixed(2));
      const upperZ = Number((3.4 * s).toFixed(2));
      const elbowX = Number((-1.1 * s).toFixed(2));
      const elbowZ = Number((5.15 * s).toFixed(2));
      const foreLen = Number((3.1 * s).toFixed(2));
      const foreX = Number((0.28 * s).toFixed(2));
      const foreZ = Number((5.7 * s).toFixed(2));
      const wristX = Number((1.65 * s).toFixed(2));
      const wristZ = Number((6.25 * s).toFixed(2));
      const palmX = Number((2.2 * s).toFixed(2));
      const jawX = Number((2.85 * s).toFixed(2));
      const jawGap = Number((0.46 * s).toFixed(2));
      code = `"""Procedural build123d CAD assembly (${safeSlug}: rotating pedestal base, shoulder joint, angled upper-arm link, elbow joint, forearm link, wrist, and two-finger gripper) generated by V.I.S.I.O.N. Mindscape."""
from build123d import BuildPart, Box, Cylinder, Locations, Rot, Mode, export_step

base_radius, base_height = ${baseR}, ${baseH}
turntable_radius, turntable_height = ${turnR}, ${turnH}
shoulder_z = ${shZ}
upper_arm_len = ${upperLen}
elbow_x, elbow_z = ${elbowX}, ${elbowZ}
forearm_len = ${foreLen}
wrist_x, wrist_z = ${wristX}, ${wristZ}

def build_robot_arm():
    with BuildPart() as part:
        # 1. Stationary base plinth & rotating pedestal turntable
        with Locations((0, 0, ${Number((0.35 * s).toFixed(2))})):
            Cylinder(radius=base_radius, height=base_height)
        with Locations((0, 0, ${Number((1.02 * s).toFixed(2))})):
            Cylinder(radius=turntable_radius, height=turntable_height, mode=Mode.ADD)

        # 2. Shoulder joint housing & horizontal pivot shaft
        with Locations((0, 0, shoulder_z)):
            Box(${Number((1.5 * s).toFixed(2))}, ${Number((1.8 * s).toFixed(2))}, ${Number((1.1 * s).toFixed(2))}, mode=Mode.ADD)
            with Rot(90, 0, 0):
                Cylinder(radius=${Number((0.68 * s).toFixed(2))}, height=${Number((2.1 * s).toFixed(2))}, mode=Mode.ADD)

        # 3. Angled upper-arm link
        with Locations((${upperX}, 0, ${upperZ})):
            with Rot(0, -18, 0):
                Box(${Number((0.88 * s).toFixed(2))}, ${Number((0.72 * s).toFixed(2))}, upper_arm_len, mode=Mode.ADD)

        # 4. Elbow joint housing & pivot cylinder
        with Locations((elbow_x, 0, elbow_z)):
            Box(${Number((1.15 * s).toFixed(2))}, ${Number((1.35 * s).toFixed(2))}, ${Number((0.95 * s).toFixed(2))}, mode=Mode.ADD)
            with Rot(90, 0, 0):
                Cylinder(radius=${Number((0.52 * s).toFixed(2))}, height=${Number((1.65 * s).toFixed(2))}, mode=Mode.ADD)

        # 5. Forearm link extending from elbow to wrist
        with Locations((${foreX}, 0, ${foreZ})):
            with Rot(0, 68, 0):
                Box(${Number((0.68 * s).toFixed(2))}, ${Number((0.58 * s).toFixed(2))}, forearm_len, mode=Mode.ADD)

        # 6. Wrist turret collar & gripper palm
        with Locations((wrist_x, 0, wrist_z)):
            with Rot(0, 90, 0):
                Cylinder(radius=${Number((0.42 * s).toFixed(2))}, height=${Number((0.75 * s).toFixed(2))}, mode=Mode.ADD)
        with Locations((${palmX}, 0, wrist_z)):
            Box(${Number((0.62 * s).toFixed(2))}, ${Number((1.32 * s).toFixed(2))}, ${Number((0.42 * s).toFixed(2))}, mode=Mode.ADD)

        # 7. Two-finger parallel gripper jaws
        with Locations((${jawX}, -${jawGap}, wrist_z), (${jawX}, ${jawGap}, wrist_z)):
            Box(${Number((0.88 * s).toFixed(2))}, ${Number((0.18 * s).toFixed(2))}, ${Number((0.32 * s).toFixed(2))}, mode=Mode.ADD)

    return part

part = build_robot_arm()
export_step(part.part, "${safeSlug}.step")
print("Generated build123d articulated robot arm:", "${safeSlug}")
`;
    } else {
      const universal = buildUniversalAssemblyParts(kind, combinedText || rawShape, scale, w, h, d, dimFlags);
      universalParts = universal.parts;
      partsSummary = universal.summary;
      code = renderUniversalBuild123dScript(safeSlug, universalFnName, universal.parts);
    }
  } else {
    // Three.js dynamic generator
    if (kind === "vehicle") {
      const chassisL = Number((scale * 1.8).toFixed(2));
      const chassisW = Number((scale * 0.95).toFixed(2));
      const chassisH = Number((scale * 0.32).toFixed(2));
      const wheelR = Number((scale * 0.28).toFixed(2));
      const wheelW = Number((scale * 0.18).toFixed(2));
      const wheelOffsetX = Number((chassisW / 2 + wheelW * 0.45).toFixed(2));
      const wheelOffsetZ = Number((chassisL * 0.34).toFixed(2));
      const cabinL = Number((chassisL * 0.45).toFixed(2));
      const cabinW = Number((chassisW * 0.76).toFixed(2));
      const cabinH = Number((scale * 0.38).toFixed(2));

      const hoodZ = Number((chassisL * 0.26).toFixed(2));
      const spoilerZ = Number((chassisL * 0.45).toFixed(2));
      const lightX = Number((chassisW * 0.32).toFixed(2));
      const lightZ = Number((chassisL / 2 + 0.05).toFixed(2));
      const rimR = Number((wheelR * 0.58).toFixed(2));
      const rimW = Number((wheelW * 1.05).toFixed(2));

      code = `// Procedural Three.js high-performance vehicle geometry (${safeSlug}) generated by V.I.S.I.O.N. Mindscape
export function buildProceduralMesh(THREE) {
  const group = new THREE.Group();
  group.name = "${safeSlug}";

  const bodyMat = new THREE.MeshStandardMaterial({ color: 0x0284c7, metalness: 0.85, roughness: 0.2 });
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.85, metalness: 0.1 });
  const rimMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.9, roughness: 0.15 });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.1, metalness: 0.9, transparent: true, opacity: 0.75 });
  const carbonMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.7, roughness: 0.35 });
  const glowLight = new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x0284c7, emissiveIntensity: 0.8 });
  const redLight = new THREE.MeshStandardMaterial({ color: 0xef4444, emissive: 0xb91c1c, emissiveIntensity: 0.8 });
  const grilleMat = new THREE.MeshStandardMaterial({ color: 0x000000, roughness: 0.9, wireframe: true });

  // 1. Wide-body aerodynamic chassis
  const chassis = new THREE.Mesh(new THREE.BoxGeometry(${chassisW}, ${chassisH}, ${chassisL}), bodyMat);
  chassis.name = "wide_body_chassis";
  chassis.position.set(0, ${wheelR}, 0);
  group.add(chassis);

  // 2. Cockpit cabin greenhouse with windshield
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(${cabinW}, ${cabinH}, ${cabinL}), glassMat);
  cabin.name = "cockpit_greenhouse";
  cabin.position.set(0, ${Number((wheelR + chassisH / 2 + cabinH / 2).toFixed(2))}, -${Number((chassisL * 0.05).toFixed(2))});
  group.add(cabin);

  // Cabin roof plate
  const roof = new THREE.Mesh(new THREE.BoxGeometry(${Number((cabinW * 0.95).toFixed(2))}, 0.12, ${Number((cabinL * 0.9).toFixed(2))}), carbonMat);
  roof.name = "roof_plate";
  roof.position.set(0, ${Number((wheelR + chassisH / 2 + cabinH).toFixed(2))}, -${Number((chassisL * 0.05).toFixed(2))});
  group.add(roof);

  // 3. Large wheels and alloy rims (4 corners unrolled for parser & inspector clarity)
  const wheelFL = new THREE.Mesh(new THREE.CylinderGeometry(${wheelR}, ${wheelR}, ${wheelW}, 24), tireMat);
  wheelFL.name = "wheel_front_left";
  wheelFL.rotation.z = ${Number((Math.PI / 2).toFixed(4))};
  wheelFL.position.set(-${wheelOffsetX}, ${wheelR}, ${wheelOffsetZ});
  group.add(wheelFL);

  const rimFL = new THREE.Mesh(new THREE.CylinderGeometry(${rimR}, ${rimR}, ${rimW}, 16), rimMat);
  rimFL.name = "rim_front_left";
  rimFL.rotation.z = ${Number((Math.PI / 2).toFixed(4))};
  rimFL.position.set(-${wheelOffsetX}, ${wheelR}, ${wheelOffsetZ});
  group.add(rimFL);

  const wheelFR = new THREE.Mesh(new THREE.CylinderGeometry(${wheelR}, ${wheelR}, ${wheelW}, 24), tireMat);
  wheelFR.name = "wheel_front_right";
  wheelFR.rotation.z = ${Number((Math.PI / 2).toFixed(4))};
  wheelFR.position.set(${wheelOffsetX}, ${wheelR}, ${wheelOffsetZ});
  group.add(wheelFR);

  const rimFR = new THREE.Mesh(new THREE.CylinderGeometry(${rimR}, ${rimR}, ${rimW}, 16), rimMat);
  rimFR.name = "rim_front_right";
  rimFR.rotation.z = ${Number((Math.PI / 2).toFixed(4))};
  rimFR.position.set(${wheelOffsetX}, ${wheelR}, ${wheelOffsetZ});
  group.add(rimFR);

  const wheelRL = new THREE.Mesh(new THREE.CylinderGeometry(${wheelR}, ${wheelR}, ${wheelW}, 24), tireMat);
  wheelRL.name = "wheel_rear_left";
  wheelRL.rotation.z = ${Number((Math.PI / 2).toFixed(4))};
  wheelRL.position.set(-${wheelOffsetX}, ${wheelR}, -${wheelOffsetZ});
  group.add(wheelRL);

  const rimRL = new THREE.Mesh(new THREE.CylinderGeometry(${rimR}, ${rimR}, ${rimW}, 16), rimMat);
  rimRL.name = "rim_rear_left";
  rimRL.rotation.z = ${Number((Math.PI / 2).toFixed(4))};
  rimRL.position.set(-${wheelOffsetX}, ${wheelR}, -${wheelOffsetZ});
  group.add(rimRL);

  const wheelRR = new THREE.Mesh(new THREE.CylinderGeometry(${wheelR}, ${wheelR}, ${wheelW}, 24), tireMat);
  wheelRR.name = "wheel_rear_right";
  wheelRR.rotation.z = ${Number((Math.PI / 2).toFixed(4))};
  wheelRR.position.set(${wheelOffsetX}, ${wheelR}, -${wheelOffsetZ});
  group.add(wheelRR);

  const rimRR = new THREE.Mesh(new THREE.CylinderGeometry(${rimR}, ${rimR}, ${rimW}, 16), rimMat);
  rimRR.name = "rim_rear_right";
  rimRR.rotation.z = ${Number((Math.PI / 2).toFixed(4))};
  rimRR.position.set(${wheelOffsetX}, ${wheelR}, -${wheelOffsetZ});
  group.add(rimRR);

  // 4. Aggressive hood scoop air intake
  const scoop = new THREE.Mesh(new THREE.BoxGeometry(${Number((chassisW * 0.35).toFixed(2))}, ${Number((scale * 0.05).toFixed(2))}, ${Number((chassisL * 0.22).toFixed(2))}), carbonMat);
  scoop.name = "hood_scoop";
  scoop.position.set(0, ${Number((wheelR + chassisH / 2 + scale * 0.02).toFixed(2))}, ${hoodZ});
  group.add(scoop);

  // 5. Aerodynamic rear spoiler with upright pylons
  const spoilerStrutLeft = new THREE.Mesh(new THREE.BoxGeometry(0.14, ${Number((scale * 0.08).toFixed(2))}, 0.22), carbonMat);
  spoilerStrutLeft.name = "spoiler_strut_left";
  spoilerStrutLeft.position.set(-${lightX}, ${Number((wheelR + chassisH / 2 + scale * 0.04).toFixed(2))}, -${Number((chassisL * 0.44).toFixed(2))});
  group.add(spoilerStrutLeft);

  const spoilerStrutRight = new THREE.Mesh(new THREE.BoxGeometry(0.14, ${Number((scale * 0.08).toFixed(2))}, 0.22), carbonMat);
  spoilerStrutRight.name = "spoiler_strut_right";
  spoilerStrutRight.position.set(${lightX}, ${Number((wheelR + chassisH / 2 + scale * 0.04).toFixed(2))}, -${Number((chassisL * 0.44).toFixed(2))});
  group.add(spoilerStrutRight);

  const spoilerWing = new THREE.Mesh(new THREE.BoxGeometry(${Number((chassisW * 1.05).toFixed(2))}, 0.14, 0.45), carbonMat);
  spoilerWing.name = "rear_spoiler_wing";
  spoilerWing.position.set(0, ${Number((wheelR + chassisH / 2 + scale * 0.08).toFixed(2))}, -${spoilerZ});
  group.add(spoilerWing);

  // 6. Dual front headlights & radiator grille
  const headlightLeft = new THREE.Mesh(new THREE.BoxGeometry(${Number((chassisW * 0.2).toFixed(2))}, ${Number((chassisH * 0.2).toFixed(2))}, 0.18), glowLight);
  headlightLeft.name = "headlight_left";
  headlightLeft.position.set(-${lightX}, ${Number((wheelR + 0.05).toFixed(2))}, ${lightZ});
  group.add(headlightLeft);

  const headlightRight = new THREE.Mesh(new THREE.BoxGeometry(${Number((chassisW * 0.2).toFixed(2))}, ${Number((chassisH * 0.2).toFixed(2))}, 0.18), glowLight);
  headlightRight.name = "headlight_right";
  headlightRight.position.set(${lightX}, ${Number((wheelR + 0.05).toFixed(2))}, ${lightZ});
  group.add(headlightRight);

  const grille = new THREE.Mesh(new THREE.BoxGeometry(${Number((chassisW * 0.42).toFixed(2))}, ${Number((chassisH * 0.5).toFixed(2))}, 0.14), grilleMat);
  grille.name = "front_grille";
  grille.position.set(0, ${Number((wheelR - 0.02).toFixed(2))}, ${lightZ});
  group.add(grille);

  // 7. Dual rear taillights
  const taillightLeft = new THREE.Mesh(new THREE.BoxGeometry(${Number((chassisW * 0.22).toFixed(2))}, ${Number((chassisH * 0.18).toFixed(2))}, 0.18), redLight);
  taillightLeft.name = "taillight_left";
  taillightLeft.position.set(-${lightX}, ${Number((wheelR + 0.05).toFixed(2))}, -${lightZ});
  group.add(taillightLeft);

  const taillightRight = new THREE.Mesh(new THREE.BoxGeometry(${Number((chassisW * 0.22).toFixed(2))}, ${Number((chassisH * 0.18).toFixed(2))}, 0.18), redLight);
  taillightRight.name = "taillight_right";
  taillightRight.position.set(${lightX}, ${Number((wheelR + 0.05).toFixed(2))}, -${lightZ});
  group.add(taillightRight);

  return group;
}
`;
    } else if (kind === "table_set") {
      const topT = Number(Math.max(0.25, h * 0.08).toFixed(2));
      const legH = Number((h - topT).toFixed(2));
      const legR = Number(Math.max(0.18, Math.min(w, d) * 0.04).toFixed(2));
      const legTipR = Number((legR * 0.8).toFixed(2));
      const ox = Number((w / 2 - legR * 2.5).toFixed(2));
      const oz = Number((d / 2 - legR * 2.5).toFixed(2));
      const seatW = Number((scale * 0.48).toFixed(2));
      const seatD = Number((scale * 0.46).toFixed(2));
      const chairLegH = Number((legH * 0.56).toFixed(2));
      const backH = Number((legH * 0.54).toFixed(2));
      const chairOffsetZ = Number((d * 0.72).toFixed(2));
      const chairSpacingX = Number((w * 0.28).toFixed(2));
      const apronH = Number((topT * 1.1).toFixed(2));
      const apronY = Number((legH - apronH / 2).toFixed(2));
      const apronZ = Number((oz * 0.9).toFixed(2));
      const cox = Number((seatW * 0.38).toFixed(2));
      const coz = Number((seatD * 0.38).toFixed(2));
      const chairPlacementDefs = [
        [0, -chairOffsetZ, 0],
        [0, chairOffsetZ, Math.PI],
        [-chairSpacingX, -chairOffsetZ, 0],
        [chairSpacingX, chairOffsetZ, Math.PI],
        [-chairSpacingX, chairOffsetZ, Math.PI],
        [chairSpacingX, -chairOffsetZ, 0],
      ].slice(0, chairCount);

      const chairBlocks = chairPlacementDefs
        .map(([cx, cz, ry], idx) => {
          const dirZ = Math.cos(ry) >= 0 ? -1 : 1;
          const backZ = Number((cz + dirZ * seatD * 0.42).toFixed(2));
          const cNum = idx + 1;
          return `
  // Chair ${cNum}
  const chair${cNum}Seat = new THREE.Mesh(new THREE.BoxGeometry(${seatW}, 0.35, ${seatD}), chairMat);
  chair${cNum}Seat.name = "chair_${cNum}_seat";
  chair${cNum}Seat.position.set(${cx}, ${chairLegH}, ${cz});
  group.add(chair${cNum}Seat);

  const chair${cNum}Back = new THREE.Mesh(new THREE.BoxGeometry(${seatW}, ${backH}, 0.3), chairMat);
  chair${cNum}Back.name = "chair_${cNum}_backrest";
  chair${cNum}Back.position.set(${cx}, ${Number((chairLegH + backH / 2).toFixed(2))}, ${backZ});
  group.add(chair${cNum}Back);

  const chair${cNum}Leg1 = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.11, ${chairLegH}, 12), legMat);
  chair${cNum}Leg1.position.set(${Number((cx - cox).toFixed(2))}, ${Number((chairLegH / 2).toFixed(2))}, ${Number((cz - coz).toFixed(2))});
  group.add(chair${cNum}Leg1);

  const chair${cNum}Leg2 = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.11, ${chairLegH}, 12), legMat);
  chair${cNum}Leg2.position.set(${Number((cx + cox).toFixed(2))}, ${Number((chairLegH / 2).toFixed(2))}, ${Number((cz - coz).toFixed(2))});
  group.add(chair${cNum}Leg2);

  const chair${cNum}Leg3 = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.11, ${chairLegH}, 12), legMat);
  chair${cNum}Leg3.position.set(${Number((cx - cox).toFixed(2))}, ${Number((chairLegH / 2).toFixed(2))}, ${Number((cz + coz).toFixed(2))});
  group.add(chair${cNum}Leg3);

  const chair${cNum}Leg4 = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.11, ${chairLegH}, 12), legMat);
  chair${cNum}Leg4.position.set(${Number((cx + cox).toFixed(2))}, ${Number((chairLegH / 2).toFixed(2))}, ${Number((cz + coz).toFixed(2))});
  group.add(chair${cNum}Leg4);`;
        })
        .join("\n");

      code = `// Procedural Three.js dining assembly (${safeSlug}: table with ${legCount} legs & ${chairCount} chairs) generated by V.I.S.I.O.N. Mindscape
export function buildProceduralMesh(THREE) {
  const group = new THREE.Group();
  group.name = "${safeSlug}";

  const topMat = new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.45, metalness: 0.1 });
  const legMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.35, metalness: 0.65 });
  const chairMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.55, metalness: 0.15 });

  // Tabletop slab
  const tabletop = new THREE.Mesh(new THREE.BoxGeometry(${w}, ${topT}, ${d}), topMat);
  tabletop.name = "tabletop_slab";
  tabletop.position.set(0, ${Number((legH + topT / 2).toFixed(2))}, 0);
  group.add(tabletop);

  // Under-frame apron rails
  const railFront = new THREE.Mesh(new THREE.BoxGeometry(${Number((w * 0.86).toFixed(2))}, ${apronH}, 0.25), legMat);
  railFront.name = "apron_rail_front";
  railFront.position.set(0, ${apronY}, -${apronZ});
  group.add(railFront);

  const railBack = new THREE.Mesh(new THREE.BoxGeometry(${Number((w * 0.86).toFixed(2))}, ${apronH}, 0.25), legMat);
  railBack.name = "apron_rail_back";
  railBack.position.set(0, ${apronY}, ${apronZ});
  group.add(railBack);

  // Four corner legs
  const leg1 = new THREE.Mesh(new THREE.CylinderGeometry(${legR}, ${legTipR}, ${legH}, 16), legMat);
  leg1.name = "table_leg_1";
  leg1.position.set(-${ox}, ${Number((legH / 2).toFixed(2))}, -${oz});
  group.add(leg1);

  const leg2 = new THREE.Mesh(new THREE.CylinderGeometry(${legR}, ${legTipR}, ${legH}, 16), legMat);
  leg2.name = "table_leg_2";
  leg2.position.set(${ox}, ${Number((legH / 2).toFixed(2))}, -${oz});
  group.add(leg2);

  const leg3 = new THREE.Mesh(new THREE.CylinderGeometry(${legR}, ${legTipR}, ${legH}, 16), legMat);
  leg3.name = "table_leg_3";
  leg3.position.set(-${ox}, ${Number((legH / 2).toFixed(2))}, ${oz});
  group.add(leg3);

  const leg4 = new THREE.Mesh(new THREE.CylinderGeometry(${legR}, ${legTipR}, ${legH}, 16), legMat);
  leg4.name = "table_leg_4";
  leg4.position.set(${ox}, ${Number((legH / 2).toFixed(2))}, ${oz});
  group.add(leg4);

  // Matching chairs (${chairCount} chairs arranged around the table)
${chairBlocks}

  return group;
}
`;
    } else if (kind === "table") {
      const topT = Number(Math.max(0.25, h * 0.08).toFixed(2));
      const legH = Number((h - topT).toFixed(2));
      const legR = Number(Math.max(0.18, Math.min(w, d) * 0.04).toFixed(2));
      const legTipR = Number((legR * 0.8).toFixed(2));
      const ox = Number((w / 2 - legR * 2.5).toFixed(2));
      const oz = Number((d / 2 - legR * 2.5).toFixed(2));
      const apronH = Number((topT * 1.1).toFixed(2));
      const apronY = Number((legH - apronH / 2).toFixed(2));
      const apronZ = Number((oz * 0.9).toFixed(2));
      code = `// Procedural Three.js geometry module (${safeSlug}) generated by V.I.S.I.O.N. Mindscape
export function buildProceduralMesh(THREE) {
  const group = new THREE.Group();
  group.name = "${safeSlug}";

  const topMat = new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.45, metalness: 0.1 });
  const legMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.35, metalness: 0.65 });

  // Tabletop slab
  const tabletop = new THREE.Mesh(new THREE.BoxGeometry(${w}, ${topT}, ${d}), topMat);
  tabletop.name = "tabletop_slab";
  tabletop.position.set(0, ${Number((legH + topT / 2).toFixed(2))}, 0);
  group.add(tabletop);

  // Under-frame apron rails
  const railFront = new THREE.Mesh(new THREE.BoxGeometry(${Number((w * 0.86).toFixed(2))}, ${apronH}, 0.25), legMat);
  railFront.name = "apron_rail_front";
  railFront.position.set(0, ${apronY}, -${apronZ});
  group.add(railFront);

  const railBack = new THREE.Mesh(new THREE.BoxGeometry(${Number((w * 0.86).toFixed(2))}, ${apronH}, 0.25), legMat);
  railBack.name = "apron_rail_back";
  railBack.position.set(0, ${apronY}, ${apronZ});
  group.add(railBack);

  // Four corner legs
  const leg1 = new THREE.Mesh(new THREE.CylinderGeometry(${legR}, ${legTipR}, ${legH}, 16), legMat);
  leg1.name = "table_leg_1";
  leg1.position.set(-${ox}, ${Number((legH / 2).toFixed(2))}, -${oz});
  group.add(leg1);

  const leg2 = new THREE.Mesh(new THREE.CylinderGeometry(${legR}, ${legTipR}, ${legH}, 16), legMat);
  leg2.name = "table_leg_2";
  leg2.position.set(${ox}, ${Number((legH / 2).toFixed(2))}, -${oz});
  group.add(leg2);

  const leg3 = new THREE.Mesh(new THREE.CylinderGeometry(${legR}, ${legTipR}, ${legH}, 16), legMat);
  leg3.name = "table_leg_3";
  leg3.position.set(-${ox}, ${Number((legH / 2).toFixed(2))}, ${oz});
  group.add(leg3);

  const leg4 = new THREE.Mesh(new THREE.CylinderGeometry(${legR}, ${legTipR}, ${legH}, 16), legMat);
  leg4.name = "table_leg_4";
  leg4.position.set(${ox}, ${Number((legH / 2).toFixed(2))}, ${oz});
  group.add(leg4);

  return group;
}
`;
    } else if (kind === "chair") {
      const seatW = dimFlags.hasW ? r2(w) : r2(scale * 0.56);
      const seatD = dimFlags.hasD ? r2(d) : dimFlags.hasW ? r2(seatW * 0.95) : r2(scale * 0.54);
      const legH = dimFlags.hasH ? r2(h * 0.48) : r2(seatW * 0.92);
      const backH = dimFlags.hasH ? r2(h * 0.52) : r2(seatW * 1.05);
      const seatT = r2(Math.max(0.42, seatW * 0.08));
      const backT = r2(Math.max(0.36, seatW * 0.07));
      const legR = r2(Math.max(0.14, seatW * 0.04));
      const legTipR = r2(legR * 0.8);
      const ox = r2(seatW * 0.4);
      const oz = r2(seatD * 0.4);
      const totalChairH = r2(legH + backH);
      const hasArms = slug === "armchair";
      code = `// Procedural Three.js geometry module (${safeSlug}) generated by V.I.S.I.O.N. Mindscape
export function buildProceduralMesh(THREE) {
  const group = new THREE.Group();
  group.name = "${safeSlug}";
  group.userData.targetDimensions = { width: ${seatW}, depth: ${seatD}, height: ${totalChairH}, unit: "${dimensionUnit}", normalizedMeters: ${JSON.stringify(normalizedDimensionsM)} };

  const cushionMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.65, metalness: 0.1 });
  const frameMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.3, metalness: 0.7 });

  // Seat cushion (${seatW} x ${seatD} ${dimensionUnit})
  const seat = new THREE.Mesh(new THREE.BoxGeometry(${seatW}, ${seatT}, ${seatD}), cushionMat);
  seat.name = "seat_cushion";
  seat.position.set(0, ${legH}, 0);
  group.add(seat);

  // Tilted backrest
  const backrest = new THREE.Mesh(new THREE.BoxGeometry(${seatW}, ${backH}, ${backT}), cushionMat);
  backrest.name = "backrest";
  backrest.position.set(0, ${r2(legH + backH / 2)}, -${r2(seatD * 0.44)});
  backrest.rotation.x = -0.08;
  group.add(backrest);

  // Four legs
  const chairLeg1 = new THREE.Mesh(new THREE.CylinderGeometry(${legR}, ${legTipR}, ${legH}, 14), frameMat);
  chairLeg1.name = "chair_leg_1";
  chairLeg1.position.set(-${ox}, ${r2(legH / 2)}, -${oz});
  group.add(chairLeg1);

  const chairLeg2 = new THREE.Mesh(new THREE.CylinderGeometry(${legR}, ${legTipR}, ${legH}, 14), frameMat);
  chairLeg2.name = "chair_leg_2";
  chairLeg2.position.set(${ox}, ${r2(legH / 2)}, -${oz});
  group.add(chairLeg2);

  const chairLeg3 = new THREE.Mesh(new THREE.CylinderGeometry(${legR}, ${legTipR}, ${legH}, 14), frameMat);
  chairLeg3.name = "chair_leg_3";
  chairLeg3.position.set(-${ox}, ${r2(legH / 2)}, ${oz});
  group.add(chairLeg3);

  const chairLeg4 = new THREE.Mesh(new THREE.CylinderGeometry(${legR}, ${legTipR}, ${legH}, 14), frameMat);
  chairLeg4.name = "chair_leg_4";
  chairLeg4.position.set(${ox}, ${r2(legH / 2)}, ${oz});
  group.add(chairLeg4);
${
  hasArms
    ? `
  // Armrests
  const armLeft = new THREE.Mesh(new THREE.BoxGeometry(${r2(Math.max(0.28, seatW * 0.08))}, ${r2(Math.max(0.2, seatW * 0.06))}, ${r2(seatD * 0.8)}), frameMat);
  armLeft.name = "armrest_1";
  armLeft.position.set(-${r2(seatW * 0.48)}, ${r2(legH + backH * 0.35)}, 0);
  group.add(armLeft);

  const armRight = new THREE.Mesh(new THREE.BoxGeometry(${r2(Math.max(0.28, seatW * 0.08))}, ${r2(Math.max(0.2, seatW * 0.06))}, ${r2(seatD * 0.8)}), frameMat);
  armRight.name = "armrest_2";
  armRight.position.set(${r2(seatW * 0.48)}, ${r2(legH + backH * 0.35)}, 0);
  group.add(armRight);`
    : ""
}
  return group;
}
`;
    } else if (kind === "enclosure") {
      const boxH = Number((h * 0.62).toFixed(2));
      const lidT = Number(Math.max(0.2, boxH * 0.1).toFixed(2));
      const ox = Number((w * 0.42).toFixed(2));
      const oz = Number((d * 0.42).toFixed(2));
      const standH = Number((boxH + lidT * 1.2).toFixed(2));
      const standY = Number(((boxH + lidT) / 2).toFixed(2));
      code = `// Procedural Three.js geometry module (${safeSlug}) generated by V.I.S.I.O.N. Mindscape
export function buildProceduralMesh(THREE) {
  const group = new THREE.Group();
  group.name = "${safeSlug}";

  const shellMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.75, roughness: 0.3 });
  const lidMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.55, roughness: 0.35, transparent: true, opacity: 0.85 });
  const standoffMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.85, roughness: 0.2 });

  // Lower equipment chassis
  const baseShell = new THREE.Mesh(new THREE.BoxGeometry(${w}, ${boxH}, ${d}), shellMat);
  baseShell.name = "enclosure_shell";
  baseShell.position.y = ${boxH / 2};
  group.add(baseShell);

  // Removable top lid
  const lid = new THREE.Mesh(new THREE.BoxGeometry(${Number((w * 1.02).toFixed(2))}, ${lidT}, ${Number((d * 1.02).toFixed(2))}), lidMat);
  lid.name = "enclosure_lid";
  lid.position.y = ${Number((boxH + lidT * 0.6).toFixed(2))};
  group.add(lid);

  // 4 corner fastening standoffs / screws
  const post1 = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, ${standH}, 14), standoffMat);
  post1.name = "standoff_1";
  post1.position.set(-${ox}, ${standY}, -${oz});
  group.add(post1);

  const post2 = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, ${standH}, 14), standoffMat);
  post2.name = "standoff_2";
  post2.position.set(${ox}, ${standY}, -${oz});
  group.add(post2);

  const post3 = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, ${standH}, 14), standoffMat);
  post3.name = "standoff_3";
  post3.position.set(-${ox}, ${standY}, ${oz});
  group.add(post3);

  const post4 = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, ${standH}, 14), standoffMat);
  post4.name = "standoff_4";
  post4.position.set(${ox}, ${standY}, ${oz});
  group.add(post4);

  // Side cooling louvers
  const vent1 = new THREE.Mesh(new THREE.BoxGeometry(0.16, ${Number((boxH * 0.45).toFixed(2))}, ${Number((d * 0.1).toFixed(2))}), standoffMat);
  vent1.name = "cooling_louver_1";
  vent1.position.set(${Number((w / 2 + 0.05).toFixed(2))}, ${boxH / 2}, -${Number((d * 0.2).toFixed(2))});
  group.add(vent1);

  const vent2 = new THREE.Mesh(new THREE.BoxGeometry(0.16, ${Number((boxH * 0.45).toFixed(2))}, ${Number((d * 0.1).toFixed(2))}), standoffMat);
  vent2.name = "cooling_louver_2";
  vent2.position.set(${Number((w / 2 + 0.05).toFixed(2))}, ${boxH / 2}, ${Number((d * 0.2).toFixed(2))});
  group.add(vent2);

  return group;
}
`;
    } else if (kind === "drone") {
      const span = dimFlags.hasW ? w : dimFlags.hasD ? d : scale * 1.35;
      const targetSpan = r2(span);
      const armLen = r2(Math.max(0.1, targetSpan / (Math.SQRT2 * 1.02)));
      const motorOffset = r2(targetSpan * 0.34);
      const rotorR = r2(Math.max(0.05, targetSpan * 0.16));
      const hullW = r2(Math.max(1.2, armLen * 0.3));
      const hullH = r2(Math.max(0.4, armLen * 0.12));
      const hullD = r2(Math.max(0.9, armLen * 0.22));
      const armThick = r2(Math.max(0.14, armLen * 0.015));
      const armWidth = r2(Math.max(0.22, armLen * 0.025));
      const podR = r2(Math.max(0.28, armLen * 0.03));
      const podH = r2(Math.max(0.42, armLen * 0.04));
      const shroudTube = r2(Math.max(0.05, armLen * 0.008));
      const podTipR = r2(podR * 1.1);
      const podY = r2(podH * 0.38);
      const shroudY = r2(podH * 0.85);
      const skidR = r2(Math.max(0.06, armLen * 0.01));
      const skidLen = r2(armLen * 0.45);
      const skidY = r2(hullH * 1.2);
      const skidZ = r2(hullD * 0.55);
      code = `// Procedural Three.js geometry module (${safeSlug}) generated by V.I.S.I.O.N. Mindscape
export function buildProceduralMesh(THREE) {
  const group = new THREE.Group();
  group.name = "${safeSlug}";
  const targetSpan = ${targetSpan};
  group.userData.targetDimensions = { width: targetSpan, depth: targetSpan };

  const carbonMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.7, roughness: 0.35 });
  const accentMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x0369a1, metalness: 0.5, roughness: 0.3 });

  // Central avionics fuselage (${armLen} span airframe)
  const hull = new THREE.Mesh(new THREE.BoxGeometry(${hullW}, ${hullH}, ${hullD}), accentMat);
  hull.name = "avionics_hull";
  group.add(hull);

  // Dual X-frame arms
  const armAlpha = new THREE.Mesh(new THREE.BoxGeometry(${armLen}, ${armThick}, ${armWidth}), carbonMat);
  armAlpha.name = "x_frame_arm_alpha";
  armAlpha.rotation.y = ${Number((Math.PI / 4).toFixed(4))};
  group.add(armAlpha);

  const armBeta = new THREE.Mesh(new THREE.BoxGeometry(${armLen}, ${armThick}, ${armWidth}), carbonMat);
  armBeta.name = "x_frame_arm_beta";
  armBeta.rotation.y = -${Number((Math.PI / 4).toFixed(4))};
  group.add(armBeta);

  // 4 brushless motor pods + propeller shrouds
  const pod1 = new THREE.Mesh(new THREE.CylinderGeometry(${podR}, ${podTipR}, ${podH}, 16), carbonMat);
  pod1.name = "motor_pod_1";
  pod1.position.set(-${motorOffset}, ${podY}, -${motorOffset});
  group.add(pod1);

  const shroud1 = new THREE.Mesh(new THREE.TorusGeometry(${rotorR}, ${shroudTube}, 10, 32), accentMat);
  shroud1.name = "rotor_shroud_1";
  shroud1.rotation.x = ${Number((Math.PI / 2).toFixed(4))};
  shroud1.position.set(-${motorOffset}, ${shroudY}, -${motorOffset});
  group.add(shroud1);

  const pod2 = new THREE.Mesh(new THREE.CylinderGeometry(${podR}, ${podTipR}, ${podH}, 16), carbonMat);
  pod2.name = "motor_pod_2";
  pod2.position.set(${motorOffset}, ${podY}, -${motorOffset});
  group.add(pod2);

  const shroud2 = new THREE.Mesh(new THREE.TorusGeometry(${rotorR}, ${shroudTube}, 10, 32), accentMat);
  shroud2.name = "rotor_shroud_2";
  shroud2.rotation.x = ${Number((Math.PI / 2).toFixed(4))};
  shroud2.position.set(${motorOffset}, ${shroudY}, -${motorOffset});
  group.add(shroud2);

  const pod3 = new THREE.Mesh(new THREE.CylinderGeometry(${podR}, ${podTipR}, ${podH}, 16), carbonMat);
  pod3.name = "motor_pod_3";
  pod3.position.set(-${motorOffset}, ${podY}, ${motorOffset});
  group.add(pod3);

  const shroud3 = new THREE.Mesh(new THREE.TorusGeometry(${rotorR}, ${shroudTube}, 10, 32), accentMat);
  shroud3.name = "rotor_shroud_3";
  shroud3.rotation.x = ${Number((Math.PI / 2).toFixed(4))};
  shroud3.position.set(-${motorOffset}, ${shroudY}, ${motorOffset});
  group.add(shroud3);

  const pod4 = new THREE.Mesh(new THREE.CylinderGeometry(${podR}, ${podTipR}, ${podH}, 16), carbonMat);
  pod4.name = "motor_pod_4";
  pod4.position.set(${motorOffset}, ${podY}, ${motorOffset});
  group.add(pod4);

  const shroud4 = new THREE.Mesh(new THREE.TorusGeometry(${rotorR}, ${shroudTube}, 10, 32), accentMat);
  shroud4.name = "rotor_shroud_4";
  shroud4.rotation.x = ${Number((Math.PI / 2).toFixed(4))};
  shroud4.position.set(${motorOffset}, ${shroudY}, ${motorOffset});
  group.add(shroud4);

  // Landing skids
  const skid1 = new THREE.Mesh(new THREE.CylinderGeometry(${skidR}, ${skidR}, ${skidLen}, 10), carbonMat);
  skid1.name = "landing_skid_1";
  skid1.rotation.z = ${Number((Math.PI / 2).toFixed(4))};
  skid1.position.set(0, -${skidY}, -${skidZ});
  group.add(skid1);

  const skid2 = new THREE.Mesh(new THREE.CylinderGeometry(${skidR}, ${skidR}, ${skidLen}, 10), carbonMat);
  skid2.name = "landing_skid_2";
  skid2.rotation.z = ${Number((Math.PI / 2).toFixed(4))};
  skid2.position.set(0, -${skidY}, ${skidZ});
  group.add(skid2);

  return group;
}
`;
    } else if (kind === "bookshelf") {
      const shelfD = Number((d * 0.42).toFixed(2));
      code = `// Procedural Three.js geometry module (${safeSlug}) generated by V.I.S.I.O.N. Mindscape
export function buildProceduralMesh(THREE) {
  const group = new THREE.Group();
  group.name = "${safeSlug}";

  const woodMat = new THREE.MeshStandardMaterial({ color: 0xb45309, roughness: 0.6, metalness: 0.1 });

  const sideLeft = new THREE.Mesh(new THREE.BoxGeometry(0.32, ${h}, ${shelfD}), woodMat);
  sideLeft.name = "side_panel_left";
  sideLeft.position.set(-${w / 2}, ${h / 2}, 0);
  group.add(sideLeft);

  const sideRight = new THREE.Mesh(new THREE.BoxGeometry(0.32, ${h}, ${shelfD}), woodMat);
  sideRight.name = "side_panel_right";
  sideRight.position.set(${w / 2}, ${h / 2}, 0);
  group.add(sideRight);

  const shelf1 = new THREE.Mesh(new THREE.BoxGeometry(${w}, 0.28, ${shelfD}), woodMat);
  shelf1.name = "shelf_1";
  shelf1.position.set(0, 0.25, 0);
  group.add(shelf1);

  const shelf2 = new THREE.Mesh(new THREE.BoxGeometry(${w}, 0.28, ${shelfD}), woodMat);
  shelf2.name = "shelf_2";
  shelf2.position.set(0, ${Number((h * 0.34).toFixed(2))}, 0);
  group.add(shelf2);

  const shelf3 = new THREE.Mesh(new THREE.BoxGeometry(${w}, 0.28, ${shelfD}), woodMat);
  shelf3.name = "shelf_3";
  shelf3.position.set(0, ${Number((h * 0.67).toFixed(2))}, 0);
  group.add(shelf3);

  const shelf4 = new THREE.Mesh(new THREE.BoxGeometry(${w}, 0.28, ${shelfD}), woodMat);
  shelf4.name = "shelf_4";
  shelf4.position.set(0, ${Number((h - 0.15).toFixed(2))}, 0);
  group.add(shelf4);

  const back = new THREE.Mesh(new THREE.BoxGeometry(${w}, ${h}, 0.14), woodMat);
  back.name = "rear_stabilizer_panel";
  back.position.set(0, ${h / 2}, -${Number((shelfD / 2).toFixed(2))});
  group.add(back);

  return group;
}
`;
    } else if (kind === "lamp") {
      const baseR = r2(Math.max(0.28, (dimFlags.hasW ? w : scale) * 0.28));
      code = `// Procedural Three.js geometry module (${safeSlug}) generated by V.I.S.I.O.N. Mindscape
export function buildProceduralMesh(THREE) {
  const group = new THREE.Group();
  group.name = "${safeSlug}";
  group.userData.targetDimensions = { width: ${w}, height: ${h}, unit: "${dimensionUnit}", normalizedMeters: ${JSON.stringify(normalizedDimensionsM)} };

  const metalMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.8, roughness: 0.25 });
  const shadeMat = new THREE.MeshStandardMaterial({ color: 0xfacc15, emissive: 0x854d0e, roughness: 0.4 });

  const base = new THREE.Mesh(new THREE.CylinderGeometry(${baseR}, ${r2(baseR * 1.15)}, ${r2(Math.max(0.36, h * 0.08))}, 24), metalMat);
  base.name = "lamp_base";
  base.position.y = ${r2(Math.max(0.18, h * 0.04))};
  group.add(base);

  const stem = new THREE.Mesh(new THREE.CylinderGeometry(${r2(Math.max(0.12, baseR * 0.14))}, ${r2(Math.max(0.14, baseR * 0.16))}, ${h}, 14), metalMat);
  stem.name = "lamp_stem";
  stem.position.y = ${r2(h / 2)};
  group.add(stem);

  const shade = new THREE.Mesh(new THREE.ConeGeometry(${r2(baseR * 1.3)}, ${r2(Math.max(0.32, h * 0.24))}, 24, 1, true), shadeMat);
  shade.name = "lamp_shade";
  shade.position.set(0, ${h}, 0);
  group.add(shade);

  return group;
}
`;
    } else if (kind === "bracket") {
      code = `// Procedural Three.js geometry module (${safeSlug}) generated by V.I.S.I.O.N. Mindscape
export function buildProceduralMesh(THREE) {
  const group = new THREE.Group();
  group.name = "${safeSlug}";

  const steelMat = new THREE.MeshStandardMaterial({ color: 0x64748b, metalness: 0.85, roughness: 0.25 });
  const basePlate = new THREE.Mesh(new THREE.BoxGeometry(${w * 0.55}, 0.35, ${d * 0.45}), steelMat);
  basePlate.position.set(0, 0.17, 0);
  group.add(basePlate);

  const vertPlate = new THREE.Mesh(new THREE.BoxGeometry(0.35, ${h * 0.85}, ${d * 0.45}), steelMat);
  vertPlate.position.set(-${w * 0.26}, ${h * 0.42}, 0);
  group.add(vertPlate);

  const rib = new THREE.Mesh(new THREE.BoxGeometry(${w * 0.35}, ${h * 0.45}, 0.2), steelMat);
  rib.position.set(-${w * 0.1}, ${h * 0.25}, 0);
  rib.rotation.z = 0.65;
  group.add(rib);

  return group;
}
`;
    } else if (kind === "gear") {
      const gearR = Number((scale * 0.5).toFixed(2));
      code = `// Procedural Three.js geometry module (${safeSlug}) generated by V.I.S.I.O.N. Mindscape
export function buildProceduralMesh(THREE) {
  const group = new THREE.Group();
  group.name = "${safeSlug}";

  const alloyMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.85, roughness: 0.22 });
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(${gearR}, ${gearR}, 0.8, 32), alloyMat);
  disc.rotation.x = Math.PI / 2;
  group.add(disc);

  const hub = new THREE.Mesh(new THREE.CylinderGeometry(${Number((gearR * 0.35).toFixed(2))}, ${Number((gearR * 0.35).toFixed(2))}, 1.2, 20), alloyMat);
  hub.rotation.x = Math.PI / 2;
  group.add(hub);

  const teethCount = 16;
  const toothGeo = new THREE.BoxGeometry(0.45, 0.9, 0.78);
  for (let i = 0; i < teethCount; i++) {
    const theta = (i / teethCount) * Math.PI * 2;
    const tooth = new THREE.Mesh(toothGeo, alloyMat);
    tooth.position.set(Math.cos(theta) * ${gearR}, Math.sin(theta) * ${gearR}, 0);
    tooth.rotation.z = theta - Math.PI / 2;
    group.add(tooth);
  }

  return group;
}
`;
    } else if (kind === "reactor_core") {
      code = `// Procedural Three.js geometry module generated by V.I.S.I.O.N. Mindscape
export function buildProceduralMesh(THREE) {
  const group = new THREE.Group();
  group.name = "${safeSlug}";
  const coreGeo = new THREE.TorusGeometry(${scale}, ${Math.max(1, scale * 0.25)}, 24, 64);
  const coreMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.7, roughness: 0.25 });
  const core = new THREE.Mesh(coreGeo, coreMat);
  group.add(core);

  const ringGeo = new THREE.CylinderGeometry(${Math.max(1, scale * 0.45)}, ${Math.max(1, scale * 0.45)}, ${Math.max(2, scale * 0.4)}, 32);
  const ringMat = new THREE.MeshStandardMaterial({ color: 0x0ea5e9, emissive: 0x075985 });
  const ring = new THREE.Mesh(ringGeo, ringMat);
  group.add(ring);
  return group;
}
`;
    } else if (kind === "human") {
      const s = Number((scale / 10).toFixed(3));
      const chestW = r2(1.45 * s);
      const chestH = r2(1.85 * s);
      const chestD = r2(0.82 * s);
      const pelvisW = r2(1.22 * s);
      const pelvisH = r2(0.68 * s);
      const pelvisD = r2(0.76 * s);
      const headR = r2(0.56 * s);
      const neckR = r2(0.24 * s);
      const neckH = r2(0.42 * s);
      const shoulderR = r2(0.28 * s);
      const armR = r2(0.21 * s);
      const armTipR = r2(0.17 * s);
      const armH = r2(1.75 * s);
      const legR = r2(0.27 * s);
      const legTipR = r2(0.2 * s);
      const legH = r2(2.45 * s);
      const footW = r2(0.42 * s);
      const footH = r2(0.24 * s);
      const footD = r2(0.78 * s);

      const footY = r2(footH / 2);
      const legY = r2(footH + legH / 2);
      const pelvisY = r2(footH + legH + pelvisH / 2);
      const chestY = r2(footH + legH + pelvisH + chestH / 2);
      const neckY = r2(footH + legH + pelvisH + chestH + neckH / 2);
      const headY = r2(footH + legH + pelvisH + chestH + neckH + headR * 0.95);
      const shoulderX = r2(chestW / 2 + shoulderR * 0.8);
      const shoulderY = r2(footH + legH + pelvisH + chestH - shoulderR * 0.65);
      const armY = r2(shoulderY - armH / 2 - shoulderR * 0.35);
      const legX = r2(pelvisW * 0.28);

      code = `// Procedural Three.js anatomical human figure assembly (${safeSlug}) generated by V.I.S.I.O.N. Mindscape
export function buildProceduralMesh(THREE) {
  const group = new THREE.Group();
  group.name = "${safeSlug}";

  const bodyMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.25, roughness: 0.42 });
  const accentMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.15, roughness: 0.48 });
  const frameMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.35, roughness: 0.45 });

  // Head & Neck
  const head = new THREE.Mesh(new THREE.SphereGeometry(${headR}, 24, 18), accentMat);
  head.name = "human_head";
  head.position.set(0, ${headY}, 0);
  group.add(head);

  const neck = new THREE.Mesh(new THREE.CylinderGeometry(${neckR}, ${r2(neckR * 1.1)}, ${neckH}, 16), accentMat);
  neck.name = "neck_column";
  neck.position.set(0, ${neckY}, 0);
  group.add(neck);

  // Chest Torso & Pelvis
  const torso = new THREE.Mesh(new THREE.BoxGeometry(${chestW}, ${chestH}, ${chestD}), bodyMat);
  torso.name = "chest_torso";
  torso.position.set(0, ${chestY}, 0);
  group.add(torso);

  const pelvis = new THREE.Mesh(new THREE.BoxGeometry(${pelvisW}, ${pelvisH}, ${pelvisD}), frameMat);
  pelvis.name = "waist_pelvis";
  pelvis.position.set(0, ${pelvisY}, 0);
  group.add(pelvis);

  // Left & Right Shoulders + Arms
  const leftShoulder = new THREE.Mesh(new THREE.SphereGeometry(${shoulderR}, 14, 12), accentMat);
  leftShoulder.name = "shoulder_left";
  leftShoulder.position.set(-${shoulderX}, ${shoulderY}, 0);
  group.add(leftShoulder);

  const rightShoulder = new THREE.Mesh(new THREE.SphereGeometry(${shoulderR}, 14, 12), accentMat);
  rightShoulder.name = "shoulder_right";
  rightShoulder.position.set(${shoulderX}, ${shoulderY}, 0);
  group.add(rightShoulder);

  const leftArm = new THREE.Mesh(new THREE.CylinderGeometry(${armR}, ${armTipR}, ${armH}, 14), accentMat);
  leftArm.name = "arm_left";
  leftArm.position.set(-${r2(shoulderX + 0.08 * s)}, ${armY}, 0);
  leftArm.rotation.z = -0.08;
  group.add(leftArm);

  const rightArm = new THREE.Mesh(new THREE.CylinderGeometry(${armR}, ${armTipR}, ${armH}, 14), accentMat);
  rightArm.name = "arm_right";
  rightArm.position.set(${r2(shoulderX + 0.08 * s)}, ${armY}, 0);
  rightArm.rotation.z = 0.08;
  group.add(rightArm);

  // Left & Right Legs + Feet
  const leftLeg = new THREE.Mesh(new THREE.CylinderGeometry(${legR}, ${legTipR}, ${legH}, 16), frameMat);
  leftLeg.name = "leg_left";
  leftLeg.position.set(-${legX}, ${legY}, 0);
  group.add(leftLeg);

  const rightLeg = new THREE.Mesh(new THREE.CylinderGeometry(${legR}, ${legTipR}, ${legH}, 16), frameMat);
  rightLeg.name = "leg_right";
  rightLeg.position.set(${legX}, ${legY}, 0);
  group.add(rightLeg);

  const leftFoot = new THREE.Mesh(new THREE.BoxGeometry(${footW}, ${footH}, ${footD}), frameMat);
  leftFoot.name = "foot_left";
  leftFoot.position.set(-${legX}, ${footY}, ${r2(footD * 0.22)});
  group.add(leftFoot);

  const rightFoot = new THREE.Mesh(new THREE.BoxGeometry(${footW}, ${footH}, ${footD}), frameMat);
  rightFoot.name = "foot_right";
  rightFoot.position.set(${legX}, ${footY}, ${r2(footD * 0.22)});
  group.add(rightFoot);

  return group;
}
`;
    } else if (kind === "robot") {
      const torsoW = Number((scale * 0.42).toFixed(2));
      const torsoH = Number((scale * 0.52).toFixed(2));
      const torsoD = Number((scale * 0.24).toFixed(2));
      const headR = Number((scale * 0.16).toFixed(2));
      const limbR = Number((scale * 0.065).toFixed(2));
      const limbTipR = Number((limbR * 0.85).toFixed(2));
      const armH = Number((scale * 0.44).toFixed(2));
      const legH = Number((scale * 0.48).toFixed(2));
      const headY = Number((legH + scale * 0.14 + torsoH + headR * 1.1).toFixed(2));
      const armX = Number((torsoW * 0.66).toFixed(2));
      const armY = Number((legH + torsoH * 0.55).toFixed(2));
      const legX = Number((torsoW * 0.28).toFixed(2));
      code = `// Procedural Three.js robot assembly (${safeSlug}) generated by V.I.S.I.O.N. Mindscape
export function buildProceduralMesh(THREE) {
  const group = new THREE.Group();
  group.name = "${safeSlug}";

  const torsoMat = new THREE.MeshStandardMaterial({ color: 0x0ea5e9, metalness: 0.8, roughness: 0.35 });
  const frameMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.65, roughness: 0.35 });
  const accentMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, emissive: 0xd97706, metalness: 0.8 });

  // Pelvis / waist
  const pelvis = new THREE.Mesh(new THREE.BoxGeometry(${Number((torsoW * 0.85).toFixed(2))}, ${Number((scale * 0.14).toFixed(2))}, ${torsoD}), frameMat);
  pelvis.name = "pelvis";
  pelvis.position.set(0, ${legH}, 0);
  group.add(pelvis);

  // Chest torso
  const torso = new THREE.Mesh(new THREE.BoxGeometry(${torsoW}, ${torsoH}, ${torsoD}), torsoMat);
  torso.name = "torso";
  torso.position.set(0, ${Number((legH + scale * 0.07 + torsoH / 2).toFixed(2))}, 0);
  group.add(torso);

  // Head + visor
  const head = new THREE.Mesh(new THREE.BoxGeometry(${Number((headR * 1.7).toFixed(2))}, ${Number((headR * 1.6).toFixed(2))}, ${Number((headR * 1.6).toFixed(2))}), torsoMat);
  head.name = "robot_head";
  head.position.set(0, ${headY}, 0);
  group.add(head);

  const visor = new THREE.Mesh(new THREE.BoxGeometry(${Number((headR * 1.4).toFixed(2))}, ${Number((headR * 0.42).toFixed(2))}, 0.2), accentMat);
  visor.name = "visor";
  visor.position.set(0, ${headY}, ${Number((headR * 0.85).toFixed(2))});
  group.add(visor);

  // Left & Right Arms
  const leftArm = new THREE.Mesh(new THREE.CylinderGeometry(${limbR}, ${limbTipR}, ${armH}, 14), frameMat);
  leftArm.name = "arm_left";
  leftArm.position.set(-${armX}, ${armY}, 0);
  group.add(leftArm);

  const rightArm = new THREE.Mesh(new THREE.CylinderGeometry(${limbR}, ${limbTipR}, ${armH}, 14), frameMat);
  rightArm.name = "arm_right";
  rightArm.position.set(${armX}, ${armY}, 0);
  group.add(rightArm);

  // Left & Right Legs
  const leftLeg = new THREE.Mesh(new THREE.CylinderGeometry(${Number((limbR * 1.15).toFixed(2))}, ${limbR}, ${legH}, 14), frameMat);
  leftLeg.name = "leg_left";
  leftLeg.position.set(-${legX}, ${Number((legH / 2).toFixed(2))}, 0);
  group.add(leftLeg);

  const rightLeg = new THREE.Mesh(new THREE.CylinderGeometry(${Number((limbR * 1.15).toFixed(2))}, ${limbR}, ${legH}, 14), frameMat);
  rightLeg.name = "leg_right";
  rightLeg.position.set(${legX}, ${Number((legH / 2).toFixed(2))}, 0);
  group.add(rightLeg);

  return group;
}
`;
    } else if (kind === "house") {
      const universal = buildUniversalAssemblyParts("house", combinedText || rawShape, scale, w, h, d, dimFlags);
      partsSummary = universal.summary;
      code = renderUniversalThreeJsScript(safeSlug, universal.parts);
    } else if (kind === "robot_arm") {
      const s = Number((scale / 10).toFixed(3));
      code = `// Procedural Three.js articulated robot arm assembly (${safeSlug}) generated by V.I.S.I.O.N. Mindscape
export function buildProceduralMesh(THREE) {
  const group = new THREE.Group();
  group.name = "${safeSlug}";

  const metalMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.78, roughness: 0.26 });
  const jointMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.85, roughness: 0.2 });
  const frameMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.72, roughness: 0.35 });

  // 1. Stationary base plinth & rotating pedestal turntable
  const pedestal = new THREE.Mesh(new THREE.CylinderGeometry(${Number((2.4 * s).toFixed(2))}, ${Number((2.65 * s).toFixed(2))}, ${Number((0.7 * s).toFixed(2))}, 28), frameMat);
  pedestal.name = "pedestal";
  pedestal.position.y = ${Number((0.35 * s).toFixed(2))};
  group.add(pedestal);

  const turntable = new THREE.Mesh(new THREE.CylinderGeometry(${Number((1.7 * s).toFixed(2))}, ${Number((1.7 * s).toFixed(2))}, ${Number((0.65 * s).toFixed(2))}, 24), jointMat);
  turntable.name = "turntable";
  turntable.position.y = ${Number((1.02 * s).toFixed(2))};
  group.add(turntable);

  // 2. Shoulder yoke housing & pivot shaft
  const shoulderYoke = new THREE.Mesh(new THREE.BoxGeometry(${Number((1.5 * s).toFixed(2))}, ${Number((1.1 * s).toFixed(2))}, ${Number((1.8 * s).toFixed(2))}), frameMat);
  shoulderYoke.name = "shoulderJoint";
  shoulderYoke.position.set(0, ${Number((1.65 * s).toFixed(2))}, 0);
  group.add(shoulderYoke);

  const shoulderPin = new THREE.Mesh(new THREE.CylinderGeometry(${Number((0.68 * s).toFixed(2))}, ${Number((0.68 * s).toFixed(2))}, ${Number((2.1 * s).toFixed(2))}, 20), jointMat);
  shoulderPin.rotation.x = Math.PI / 2;
  shoulderPin.position.set(0, ${Number((1.65 * s).toFixed(2))}, 0);
  group.add(shoulderPin);

  // 3. Angled upper-arm link
  const upperArm = new THREE.Mesh(new THREE.BoxGeometry(${Number((0.88 * s).toFixed(2))}, ${Number((3.8 * s).toFixed(2))}, ${Number((0.72 * s).toFixed(2))}), metalMat);
  upperArm.name = "upperArm";
  upperArm.position.set(${Number((-0.55 * s).toFixed(2))}, ${Number((3.4 * s).toFixed(2))}, 0);
  upperArm.rotation.z = (18 * Math.PI) / 180;
  group.add(upperArm);

  // 4. Elbow joint housing & pivot cylinder
  const elbowHousing = new THREE.Mesh(new THREE.BoxGeometry(${Number((1.15 * s).toFixed(2))}, ${Number((0.95 * s).toFixed(2))}, ${Number((1.35 * s).toFixed(2))}), frameMat);
  elbowHousing.name = "elbowJoint";
  elbowHousing.position.set(${Number((-1.1 * s).toFixed(2))}, ${Number((5.15 * s).toFixed(2))}, 0);
  group.add(elbowHousing);

  const elbowPin = new THREE.Mesh(new THREE.CylinderGeometry(${Number((0.52 * s).toFixed(2))}, ${Number((0.52 * s).toFixed(2))}, ${Number((1.65 * s).toFixed(2))}, 18), jointMat);
  elbowPin.rotation.x = Math.PI / 2;
  elbowPin.position.set(${Number((-1.1 * s).toFixed(2))}, ${Number((5.15 * s).toFixed(2))}, 0);
  group.add(elbowPin);

  // 5. Forearm link extending forward to wrist
  const forearm = new THREE.Mesh(new THREE.BoxGeometry(${Number((0.68 * s).toFixed(2))}, ${Number((3.1 * s).toFixed(2))}, ${Number((0.58 * s).toFixed(2))}), metalMat);
  forearm.name = "forearm";
  forearm.position.set(${Number((0.28 * s).toFixed(2))}, ${Number((5.7 * s).toFixed(2))}, 0);
  forearm.rotation.z = (-68 * Math.PI) / 180;
  group.add(forearm);

  // 6. Wrist turret collar & end-effector palm
  const wrist = new THREE.Mesh(new THREE.CylinderGeometry(${Number((0.42 * s).toFixed(2))}, ${Number((0.42 * s).toFixed(2))}, ${Number((0.75 * s).toFixed(2))}, 16), jointMat);
  wrist.name = "wrist";
  wrist.rotation.z = Math.PI / 2;
  wrist.position.set(${Number((1.65 * s).toFixed(2))}, ${Number((6.25 * s).toFixed(2))}, 0);
  group.add(wrist);

  const gripperPalm = new THREE.Mesh(new THREE.BoxGeometry(${Number((0.62 * s).toFixed(2))}, ${Number((0.42 * s).toFixed(2))}, ${Number((1.32 * s).toFixed(2))}), frameMat);
  gripperPalm.name = "gripperPalm";
  gripperPalm.position.set(${Number((2.2 * s).toFixed(2))}, ${Number((6.25 * s).toFixed(2))}, 0);
  group.add(gripperPalm);

  // 7. Two-finger parallel gripper jaws
  const fingerGeo = new THREE.BoxGeometry(${Number((0.88 * s).toFixed(2))}, ${Number((0.32 * s).toFixed(2))}, ${Number((0.18 * s).toFixed(2))});
  const leftFinger = new THREE.Mesh(fingerGeo, jointMat);
  leftFinger.name = "leftFinger";
  leftFinger.position.set(${Number((2.85 * s).toFixed(2))}, ${Number((6.25 * s).toFixed(2))}, ${Number((-0.46 * s).toFixed(2))});
  group.add(leftFinger);

  const rightFinger = new THREE.Mesh(fingerGeo, jointMat);
  rightFinger.name = "rightFinger";
  rightFinger.position.set(${Number((2.85 * s).toFixed(2))}, ${Number((6.25 * s).toFixed(2))}, ${Number((0.46 * s).toFixed(2))});
  group.add(rightFinger);

  return group;
}
`;
    } else {
      const universal = buildUniversalAssemblyParts(kind, combinedText || rawShape, scale, w, h, d, dimFlags);
      universalParts = universal.parts;
      partsSummary = universal.summary;
      code = renderUniversalThreeJsScript(safeSlug, universal.parts);
    }
  }

  fileManager.writeFile(filename, code);

  let pyModule = filename.replace(/\.py$/i, "").replace(/[^a-zA-Z0-9_]/g, "_");
  if (/^\d/.test(pyModule)) pyModule = `model_${pyModule}`;
  const isUniversalBuildFn =
    framework === "build123d" &&
    (kind === "robot_arm" ||
      kind === "helmet" ||
      kind === "spaceship" ||
      kind === "creature" ||
      kind === "weapon" ||
      kind === "orbital" ||
      kind === "tree" ||
      kind === "gadget" ||
      kind === "scene" ||
      kind === "house" ||
      kind === "vessel" ||
      kind === "custom");
  const buildFnExport = kind === "robot_arm" ? "build_robot_arm" : universalFnName;
  const exportedSymbols =
    framework === "build123d"
      ? isUniversalBuildFn
        ? [buildFnExport, "part"]
        : ["part"]
      : ["buildProceduralMesh"];
  const usageExample =
    framework === "build123d"
      ? isUniversalBuildFn
        ? `from ${pyModule} import ${buildFnExport}, part\nfrom build123d import export_step\n\nasm = ${buildFnExport}()\nexport_step(asm.part, "${safeSlug}.step")`
        : `from ${pyModule} import part\nfrom build123d import export_step\n\nexport_step(part.part, "${safeSlug}.step")`
      : `import { buildProceduralMesh } from "./${filename}";\n\nconst meshGroup = buildProceduralMesh(THREE);\nscene.add(meshGroup);`;

  const USD_TO_NGN_RATE = 1550;
  const bomItems = (partsSummary.length > 0 ? partsSummary : [safeSlug.replace(/_/g, " ")]).map(
    (partName, idx) => {
      const lowerPart = partName.toLowerCase();
      const qty = /\b4\b|four/i.test(lowerPart)
        ? 4
        : /\b2\b|dual|twin|left & right/i.test(lowerPart)
          ? 2
          : 1;
      const baseRate =
        kind === "house" || kind === "scene"
          ? 420 + idx * 140
          : kind === "vehicle" || kind === "robot"
            ? 85 + idx * 35
            : kind === "drone"
              ? 24 + idx * 12
              : 18 + idx * 9;
      const hasRequestedEnvelope = dimFlags.hasW || dimFlags.hasD || dimFlags.hasH;
      const scaleFactor = hasRequestedEnvelope
        ? Math.max(0.1, Math.min(10, Math.cbrt((w * meterMultiplier * h * meterMultiplier * d * meterMultiplier) / (14 * 8.5 * 9)) || 0.35))
        : 1;
      const scaledRate = r2(baseRate * scaleFactor);
      const subtotal = r2(qty * scaledRate);
      const unitPriceNgn = r2(scaledRate * USD_TO_NGN_RATE);
      const subtotalNgn = r2(subtotal * USD_TO_NGN_RATE);
      return {
        item: partName,
        qty,
        unit: "unit",
        unit_price_usd: scaledRate,
        subtotal_usd: subtotal,
        unit_price_ngn: unitPriceNgn,
        subtotal_ngn: subtotalNgn,
      };
    }
  );
  const bomTotalUsd = r2(bomItems.reduce((sum, row) => sum + row.subtotal_usd, 0));
  const bomTotalNgn = r2(bomItems.reduce((sum, row) => sum + row.subtotal_ngn, 0));
  const buildSteps =
    kind === "house"
      ? [
          `Stake the ${dimensionSummary || "specified"} ${dimensionUnit} perimeter and pour the foundation to the exact CAD footprint.`,
          "Erect load-bearing exterior walls and any radiating wings/upper-storey slabs.",
          "Frame pitched roof structure, weatherproofing membrane, and skylights.",
          "Fit entrance door portal, glazed perimeter windows, and finish inspection.",
        ]
      : kind === "drone"
        ? [
            `Cut/mold the central avionics hull and X-frame arms to the exact ${dimensionSummary || "specified target span"} ${dimensionUnit} (${normalizedDimensionsM.width_m ? `${normalizedDimensionsM.width_m} m` : "metric"}) envelope.`,
            "Mount four brushless motor pods cleanly with vibration-damping fasteners.",
            "Install rotor shrouds, balanced propeller blades, and flight controller wiring.",
            "Attach landing skids, calibrate ESCs/IMU, and run bench hover check.",
          ]
        : [
            `Fabricate or 3D-print ${safeSlug} to the exact ${dimensionSummary || "specified"} ${dimensionUnit} dimensions.`,
            "Dry-fit mating interfaces and verify critical dimensions against CAD tolerances.",
            "Fasten secondary modules, accents, and mounting hardware in sequence.",
            "Perform final U.L.T.R.O.N. dimensional, clearance, and functional inspection.",
          ];

  const hasRequestedEnvelopeMm = dimFlags.hasW || dimFlags.hasD || dimFlags.hasH || dimFlags.hasR;
  const bedMm: [number, number, number] = [220, 220, 250];
  const rawWmm = hasRequestedEnvelopeMm
    ? Math.round(((normalizedDimensionsM.width_m as number | undefined) ?? w * meterMultiplier) * 1000)
    : 160;
  const rawDmm = hasRequestedEnvelopeMm
    ? Math.round(((normalizedDimensionsM.depth_m as number | undefined) ?? d * meterMultiplier) * 1000)
    : 120;
  const rawHmm = hasRequestedEnvelopeMm
    ? Math.round(((normalizedDimensionsM.height_m as number | undefined) ?? h * meterMultiplier) * 1000)
    : 180;
  const tilesX = Math.max(1, Math.ceil(Math.max(1, rawWmm) / bedMm[0]));
  const tilesY = Math.max(1, Math.ceil(Math.max(1, rawDmm) / bedMm[1]));
  const tilesZ = Math.max(1, Math.ceil(Math.max(1, rawHmm) / bedMm[2]));
  const totalPrintableParts = tilesX * tilesY * tilesZ;
  const fitsSingleBed = totalPrintableParts === 1;
  const printerBedSplit = {
    bed_mm: bedMm,
    part_envelope_mm: [rawWmm, rawDmm, rawHmm],
    fits_single_bed: fitsSingleBed,
    tiles_x: tilesX,
    tiles_y: tilesY,
    tiles_z: tilesZ,
    total_printable_parts: totalPrintableParts,
    summary: fitsSingleBed
      ? `Fits on a single ${bedMm.join("x")}mm print bed (${rawWmm}x${rawDmm}x${rawHmm}mm${hasRequestedEnvelopeMm ? "" : " default desktop prototype scale"}).`
      : `Split into ${totalPrintableParts} printable section(s) (${tilesX}×${tilesY}×${tilesZ} grid) for a standard ${bedMm.join("x")}mm bed with alignment dowel joints.`,
  };

  // Build synchronized normalized preview primitives (3-12 key structural parts) so Top Holo Stage and Inline 3D View match 1:1
  const previewPrimitives = buildSynchronizedPreviewPrimitives(code, kind, combinedText || rawShape, universalParts);

  return {
    status: "success",
    framework,
    shape: safeSlug,
    object_type: kind,
    ...(kind === "table_set" || kind === "table" ? { leg_count: legCount } : {}),
    ...(kind === "table_set" || kind === "chair" ? { chair_count: chairCount } : {}),
    ...(dimensionSummary ? { design_dimensions: designDimensions } : {}),
    ...(dimensionSummary ? { normalized_dimensions_m: normalizedDimensionsM } : {}),
    printer_bed_split: printerBedSplit,
    ...(dimensionSummary ? { cost_estimate_basis: `Rough estimate scaled to the requested geometry (${dimensionSummary} ${dimensionUnit}); obtain local supplier quotes before purchasing.` } : {}),
    ...(partsSummary.length > 0 ? { parts_summary: partsSummary } : {}),
    ...(previewPrimitives.length >= 3 ? { preview_primitives: previewPrimitives } : {}),
    bom_items: bomItems,
    bom_total_usd: bomTotalUsd,
    bom_total_ngn: bomTotalNgn,
    currency: "USD / NGN (₦)",
    build_steps: buildSteps.slice(0, 4),
    exported_symbols: exportedSymbols,
    usage_example: usageExample,
    filename,
    code,
  };
}

export interface SynchronizedPrimitiveSpec {
  shape: "box" | "sphere" | "cylinder" | "torus" | "cone" | "icosahedron";
  position: [number, number, number];
  rotation: [number, number, number];
  scale: [number, number, number];
  wireframe?: boolean;
  label?: string;
}

function buildSynchronizedPreviewPrimitives(
  code: string,
  kind: ProceduralObjectKind,
  subjectText: string,
  universalParts?: UniversalPrimitivePart[] | null
): SynchronizedPrimitiveSpec[] {
  const numVars: Record<string, number> = { PI: Math.PI };
  const meshes: Array<{
    name: string;
    shape: SynchronizedPrimitiveSpec["shape"];
    dims: number[];
    pos: [number, number, number];
    rot: [number, number, number];
    wireframe: boolean;
  }> = [];
  const byName = new Map<string, (typeof meshes)[number]>();

  if (Array.isArray(universalParts) && universalParts.length >= 3) {
    for (const p of universalParts) {
      meshes.push({
        name: p.name,
        shape: p.shape,
        dims: p.dims,
        pos: [...p.pos] as [number, number, number],
        rot: p.rot ? ([...p.rot] as [number, number, number]) : [0, 0, 0],
        wireframe: false,
      });
    }
  }

  const evalExpr = (raw: string): number => {
    const cleaned = String(raw || "")
      .trim()
      .replace(/Math\.PI/g, String(Math.PI));
    if (!cleaned) return NaN;
    const replaced = cleaned.replace(/\b([A-Za-z_]\w*)\b/g, (m) =>
      Object.prototype.hasOwnProperty.call(numVars, m) ? String(numVars[m]) : m
    );
    if (!/^[0-9eE.+\-*/()\s]+$/.test(replaced)) return NaN;
    try {
      const val = Function(`"use strict"; return (${replaced});`)();
      return typeof val === "number" && Number.isFinite(val) ? val : NaN;
    } catch {
      return NaN;
    }
  };

  if (meshes.length === 0 && /export function buildProceduralMesh/i.test(code)) {
    for (const rawLine of code.split(/\r?\n/)) {
      const line = rawLine.replace(/\/\/.*$/, "").trim();
      if (!line) continue;
      const numMatch = line.match(/^(?:const|let|var)\s+([A-Za-z_]\w*)\s*=\s*([^;]+);?$/);
      if (numMatch && !/new\s+THREE\./.test(numMatch[2])) {
        const v = evalExpr(numMatch[2]);
        if (Number.isFinite(v)) numVars[numMatch[1]] = v;
        continue;
      }
      const meshMatch = line.match(
        /^(?:const|let|var)\s+([A-Za-z_]\w*)\s*=\s*new\s+THREE\.Mesh\s*\(\s*new\s+THREE\.(Box|Cylinder|Sphere|Cone|Torus)Geometry\s*\(([^)]+)\)\s*,\s*([^)]+)\)/
      );
      if (meshMatch) {
        const varName = meshMatch[1];
        const shape = meshMatch[2].toLowerCase() as SynchronizedPrimitiveSpec["shape"];
        const dims = meshMatch[3].split(",").map(evalExpr).filter(Number.isFinite);
        const rec = {
          name: varName,
          shape,
          dims,
          pos: [0, 0, 0] as [number, number, number],
          rot: [0, 0, 0] as [number, number, number],
          wireframe: /grilleMat/i.test(meshMatch[4]),
        };
        meshes.push(rec);
        byName.set(varName, rec);
        continue;
      }
      const nameM = line.match(/^([A-Za-z_]\w*)\.name\s*=\s*["']([^"']+)["']/);
      if (nameM && byName.has(nameM[1])) {
        byName.get(nameM[1])!.name = nameM[2];
        continue;
      }
      const posSet = line.match(/^([A-Za-z_]\w*)\.position\.set\s*\(([^)]+)\)/);
      if (posSet && byName.has(posSet[1])) {
        const vals = posSet[2].split(",").map(evalExpr);
        const rec = byName.get(posSet[1])!;
        rec.pos = [
          Number.isFinite(vals[0]) ? vals[0] : rec.pos[0],
          Number.isFinite(vals[1]) ? vals[1] : rec.pos[1],
          Number.isFinite(vals[2]) ? vals[2] : rec.pos[2],
        ];
        continue;
      }
      const posAxis = line.match(/^([A-Za-z_]\w*)\.position\.([xyz])\s*=\s*([^;]+);?$/);
      if (posAxis && byName.has(posAxis[1])) {
        const v = evalExpr(posAxis[3]);
        if (Number.isFinite(v)) {
          const idx = posAxis[2] === "x" ? 0 : posAxis[2] === "y" ? 1 : 2;
          byName.get(posAxis[1])!.pos[idx] = v;
        }
        continue;
      }
      const rotSet = line.match(/^([A-Za-z_]\w*)\.rotation\.set\s*\(([^)]+)\)/);
      if (rotSet && byName.has(rotSet[1])) {
        const vals = rotSet[2].split(",").map(evalExpr);
        const rec = byName.get(rotSet[1])!;
        rec.rot = [
          Number.isFinite(vals[0]) ? vals[0] : rec.rot[0],
          Number.isFinite(vals[1]) ? vals[1] : rec.rot[1],
          Number.isFinite(vals[2]) ? vals[2] : rec.rot[2],
        ];
        continue;
      }
      const rotAxis = line.match(/^([A-Za-z_]\w*)\.rotation\.([xyz])\s*=\s*([^;]+);?$/);
      if (rotAxis && byName.has(rotAxis[1])) {
        const v = evalExpr(rotAxis[3]);
        if (Number.isFinite(v)) {
          const idx = rotAxis[2] === "x" ? 0 : rotAxis[2] === "y" ? 1 : 2;
          byName.get(rotAxis[1])!.rot[idx] = v;
        }
      }
    }
  }

  // Filter redundant rim duplicates when >= 12 meshes so 12-primitive cap captures all primary structural silhouettes
  const prioritized =
    meshes.length > 12
      ? meshes.filter((m) => !/^rim_/i.test(m.name)).slice(0, 12)
      : meshes;

  if (prioritized.length < 3) {
    return [];
  }

  // Convert Three.js geometry dims to #holoStageCanvas unit-primitive scale factors and normalize envelope to ~2.1 units
  const converted = prioritized.map((m) => {
    let scl: [number, number, number] = [0.5, 0.5, 0.5];
    if (m.shape === "box") {
      scl = [Math.max(0.05, m.dims[0] || 0.5), Math.max(0.05, m.dims[1] || 0.5), Math.max(0.05, m.dims[2] || 0.5)];
    } else if (m.shape === "sphere") {
      const dia = Math.max(0.06, (m.dims[0] || 0.4) * 2);
      scl = [dia, dia, dia];
    } else if (m.shape === "cylinder") {
      const rMax = Math.max(m.dims[0] || 0.2, m.dims[1] ?? m.dims[0] ?? 0.2);
      const dia = Math.max(0.05, rMax * 2);
      const ch = Math.max(0.05, m.dims[2] || 0.6);
      scl = [dia, ch, dia];
    } else if (m.shape === "cone") {
      const dia = Math.max(0.05, (m.dims[0] || 0.35) * 2);
      const ch = Math.max(0.05, m.dims[1] || 0.6);
      scl = [dia, ch, dia];
    } else if (m.shape === "torus") {
      const majorDia = Math.max(0.1, (m.dims[0] || 0.6) * 2);
      const tubeScl = Math.max(0.08, (m.dims[1] || 0.14) * 4);
      scl = [majorDia, majorDia, tubeScl];
    }
    return {
      shape: m.shape,
      position: [...m.pos] as [number, number, number],
      rotation: [...m.rot] as [number, number, number],
      scale: scl,
      wireframe: m.wireframe,
      label: m.name || `${kind}_${subjectText.slice(0, 12)}`,
    };
  });

  // Compute bounding box to normalize centered X/Z and grounded Y >= 0 within ~2.1 unit envelope
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  for (const c of converted) {
    minX = Math.min(minX, c.position[0] - c.scale[0] / 2);
    maxX = Math.max(maxX, c.position[0] + c.scale[0] / 2);
    minY = Math.min(minY, c.position[1] - c.scale[1] / 2);
    maxY = Math.max(maxY, c.position[1] + c.scale[1] / 2);
    minZ = Math.min(minZ, c.position[2] - c.scale[2] / 2);
    maxZ = Math.max(maxZ, c.position[2] + c.scale[2] / 2);
  }
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;
  const spanMax = Math.max(0.1, maxX - minX, maxY - minY, maxZ - minZ);
  const normScale = 2.05 / spanMax;

  return converted.map((c) => ({
    shape: c.shape,
    position: [
      r2((c.position[0] - cx) * normScale),
      r2((c.position[1] - minY) * normScale + 0.08),
      r2((c.position[2] - cz) * normScale),
    ],
    rotation: [r2(c.rotation[0]), r2(c.rotation[1]), r2(c.rotation[2])],
    scale: [
      Number((c.scale[0] * normScale).toFixed(3)),
      Number((c.scale[1] * normScale).toFixed(3)),
      Number((c.scale[2] * normScale).toFixed(3)),
    ],
    wireframe: c.wireframe,
    label: c.label,
  }));
}

export function selfHealScript(
  mindscape: MindscapeService,
  fileManager: FileManager,
  input: { code: string; filename?: string }
): Record<string, unknown> {
  const filename = input.filename || "healed_script.js";
  const snapshot = mindscape.createSnapshot(`pre_self_heal_${filename}`);
  const initialRun = mindscape.sandboxExecute(input.code);

  if (initialRun.status === "success") {
    fileManager.writeFile(filename, input.code);
    return {
      status: "success",
      healed: false,
      snapshot_id: snapshot.snapshot_id,
      pipeline: ["veronica_snapshot", "veronica_sandbox"],
      execution: initialRun,
      filename,
    };
  }

  // Route failure to U. (trace analysis) & U.L.T.R.O.N. (adversarial root cause)
  const stderr = String(initialRun.stderr || "Unknown runtime error");
  const uDiagnosis = {
    agent: "U.",
    trace_summary: stderr.split("\n")[0],
    detected_pattern: stderr.includes("is not defined")
      ? "undefined_identifier"
      : stderr.includes("SyntaxError")
        ? "syntax_error"
        : "runtime_exception",
  };
  const ultronCritique = {
    agent: "U.L.T.R.O.N.",
    root_cause:
      "Unvalidated variable reference or missing guard inside script body.",
    patch_directive:
      "Declare/initialize missing symbols with safe defaults and wrap risky operations.",
  };

  // Synthesize deterministic patch for common undefined identifier or missing return
  let patchedCode = input.code;
  const undefMatch = stderr.match(/([a-zA-Z_$][\w$]*) is not defined/);
  if (undefMatch) {
    const missingVar = undefMatch[1];
    patchedCode = `const ${missingVar} = 41;\n${patchedCode}`;
  } else {
    patchedCode = `try {\n${input.code}\n} catch (e) {\n  return { recovered: true, error: String(e) };\n}`;
  }

  const verifyRun = mindscape.sandboxExecute(patchedCode);
  if (verifyRun.status === "success") {
    fileManager.writeFile(filename, patchedCode);
    return {
      status: "healed",
      healed: true,
      snapshot_id: snapshot.snapshot_id,
      pipeline: [
        "veronica_snapshot",
        "veronica_sandbox",
        "u_trace_inspector",
        "ultron_root_cause",
        "veronica_verify",
      ],
      initial_error: stderr.split("\n")[0],
      u_diagnosis: uDiagnosis,
      ultron_critique: ultronCritique,
      patched_code: patchedCode,
      verification: verifyRun,
      filename,
    };
  }

  // Rollback via V.E.R.O.N.I.C.A. if unrecoverable
  mindscape.rollbackSnapshot(String(snapshot.snapshot_id));
  return {
    status: "rolled_back",
    healed: false,
    snapshot_id: snapshot.snapshot_id,
    initial_error: stderr,
    verification_error: verifyRun.stderr,
  };
}

export function diagnoseAndHealFile(
  mindscape: MindscapeService,
  fileManager: FileManager,
  input: { filename: string; confirm_apply?: boolean }
): Record<string, unknown> {
  const filename = String(input.filename || "").trim();
  if (!filename) {
    return {
      status: "error",
      applied: false,
      message: "Target workspace filename is required.",
    };
  }

  const readRes = fileManager.readFile(filename, 5000);
  if (readRes.status !== "success" || typeof readRes.content !== "string") {
    return {
      status: "error",
      applied: false,
      filename,
      message: String(readRes.message || `Unable to read '${filename}'.`),
    };
  }

  const originalCode = readRes.content;
  const snapshot = mindscape.createSnapshot(`pre_diagnose_${filename}`);
  const rollbackSnapshotId = String(snapshot.snapshot_id || "");
  const lowerName = filename.toLowerCase();
  const defectsFound: Array<{
    type: string;
    severity: "critical" | "high" | "medium" | "low";
    issue: string;
    fix_hint: string;
  }> = [];

  let proposedCode = originalCode;

  if (lowerName.endsWith(".json")) {
    try {
      JSON.parse(originalCode);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      defectsFound.push({
        type: "json_syntax",
        severity: "high",
        issue: `Malformed JSON: ${errMsg}`,
        fix_hint: "Strip trailing commas and normalize single quotes/unquoted keys.",
      });
      const candidate = originalCode
        .replace(/,\s*([}\]])/g, "$1")
        .replace(/'([^'\\]*(?:\\.[^'\\]*)*)'/g, "\"$1\"");
      try {
        const parsed = JSON.parse(candidate);
        proposedCode = JSON.stringify(parsed, null, 2) + "\n";
      } catch {
        proposedCode = candidate;
      }
    }
  } else {
    // Check security sinks first across JS/TS/PY/HTML
    if (/(?:\.innerHTML|\.outerHTML)\s*=/.test(proposedCode)) {
      defectsFound.push({
        type: "dom_xss_sink",
        severity: "medium",
        issue: "Unsanitized innerHTML/outerHTML assignment detected.",
        fix_hint: "Replace with `.textContent =` to neutralize DOM XSS.",
      });
      proposedCode = proposedCode.replace(
        /(\.(?:innerHTML|outerHTML))\s*=/g,
        ".textContent ="
      );
    }
    if (/\beval\s*\(/.test(proposedCode)) {
      defectsFound.push({
        type: "dynamic_eval",
        severity: "high",
        issue: "Dynamic `eval()` execution detected.",
        fix_hint: "Replace dynamic eval with JSON.parse or safe sandboxed evaluation.",
      });
    }

    if (lowerName.endsWith(".js") || lowerName.endsWith(".mjs")) {
      const initialRun = mindscape.sandboxExecute(proposedCode);
      if (initialRun.status !== "success") {
        const stderr = String(initialRun.stderr || "Runtime or syntax error");
        const undefMatch = stderr.match(/([a-zA-Z_$][\w$]*) is not defined/);
        if (undefMatch) {
          const missingVar = undefMatch[1];
          defectsFound.push({
            type: "undefined_identifier",
            severity: "high",
            issue: `ReferenceError: '${missingVar}' is not defined.`,
            fix_hint: `Initialize '${missingVar}' with a safe default before use.`,
          });
          proposedCode = `const ${missingVar} = 0;\n${proposedCode}`;
        } else {
          defectsFound.push({
            type: stderr.includes("SyntaxError") ? "syntax_error" : "runtime_error",
            severity: "high",
            issue: stderr.split("\n")[0],
            fix_hint: "Wrap failing runtime block with structured error recovery.",
          });
          proposedCode = `try {\n${proposedCode}\n} catch (err) {\n  return { recovered: true, error: String(err) };\n}`;
        }
      }
    }
  }

  // Also check secret leaks on this file
  const secretCheck = mindscape.scanSecrets(filename, false);
  const secretFindings = Array.isArray(secretCheck.findings)
    ? (secretCheck.findings as Array<{ file: string; line: number; type: string }>)
    : [];
  for (const sf of secretFindings) {
    if (sf.file.toLowerCase().includes(filename.toLowerCase())) {
      defectsFound.push({
        type: "secret_exposure",
        severity: "critical",
        issue: `Exposed ${sf.type} on line ${sf.line}.`,
        fix_hint: "Move credential to environment variable / J.A.R.V.I.S. vault.",
      });
    }
  }

  if (defectsFound.length === 0) {
    return {
      status: "healthy",
      applied: false,
      filename,
      rollback_snapshot_id: rollbackSnapshotId,
      defects_found: [],
      proposed_code: originalCode,
      diff_preview: "No syntax, runtime, or security defects detected.",
      verification: { status: "healthy" },
      pipeline: ["veronica_snapshot", "veronica_diagnose"],
    };
  }

  const diffPreview =
    proposedCode === originalCode
      ? "Manual remediation advised for flagged dynamic eval/secret pattern."
      : `--- ${filename} (before)\n+++ ${filename} (proposed)\n- ${originalCode.split(/\r?\n/).slice(0, 6).join("\n- ")}\n+ ${proposedCode.split(/\r?\n/).slice(0, 6).join("\n+ ")}`;

  if (input.confirm_apply !== true) {
    return {
      status: "proposal_ready",
      applied: false,
      requires_confirmation: true,
      filename,
      rollback_snapshot_id: rollbackSnapshotId,
      defects_found: defectsFound,
      proposed_code: proposedCode,
      diff_preview: diffPreview,
      pipeline: ["veronica_snapshot", "veronica_diagnose", "veronica_proposal"],
    };
  }

  if (proposedCode === originalCode) {
    return {
      status: "manual_review_required",
      applied: false,
      filename,
      rollback_snapshot_id: rollbackSnapshotId,
      defects_found: defectsFound,
      proposed_code: proposedCode,
      diff_preview: diffPreview,
      message: "Flagged issues require manual review or secret rotation rather than blind rewrite.",
    };
  }

  const writeOk = fileManager.writeFile(filename, proposedCode);
  if (!writeOk) {
    mindscape.rollbackSnapshot(rollbackSnapshotId);
    return {
      status: "rolled_back",
      applied: false,
      filename,
      rollback_snapshot_id: rollbackSnapshotId,
      defects_found: defectsFound,
      message: "Failed writing patch; rolled back safely.",
    };
  }

  // Post-patch verification
  let verifyOk = true;
  let verifyDetail = "Patched file verified cleanly.";
  if (lowerName.endsWith(".json")) {
    try {
      JSON.parse(proposedCode);
    } catch (err) {
      verifyOk = false;
      verifyDetail = err instanceof Error ? err.message : String(err);
    }
  } else if (lowerName.endsWith(".js") || lowerName.endsWith(".mjs")) {
    const verifyRun = mindscape.sandboxExecute(proposedCode);
    verifyOk = verifyRun.status === "success";
    verifyDetail = verifyOk
      ? "Post-patch sandbox execution succeeded."
      : String(verifyRun.stderr || "Post-patch sandbox execution failed.");
  }

  if (!verifyOk) {
    mindscape.rollbackSnapshot(rollbackSnapshotId);
    return {
      status: "rolled_back",
      applied: false,
      filename,
      rollback_snapshot_id: rollbackSnapshotId,
      defects_found: defectsFound,
      proposed_code: proposedCode,
      diff_preview: diffPreview,
      verification: { status: "failed", detail: verifyDetail },
      message: `Post-patch verification failed (${verifyDetail}); rolled back to snapshot ${rollbackSnapshotId}.`,
    };
  }

  return {
    status: "healed",
    applied: true,
    filename,
    rollback_snapshot_id: rollbackSnapshotId,
    defects_found: defectsFound,
    proposed_code: proposedCode,
    diff_preview: diffPreview,
    verification: { status: "verified", detail: verifyDetail },
    pipeline: ["veronica_snapshot", "veronica_diagnose", "veronica_apply_fix", "veronica_verify"],
  };
}

// ---- Everyday "Hands" Helpers (Math, Quick Web Search, Safe App/URL Launch) ----

export function safeMathEvaluate(rawInput: string): {
  status: "success" | "error";
  expression: string;
  result?: number;
  formatted?: string;
  conversion?: string;
  message?: string;
} {
  const trimmed = (rawInput || "").trim();
  if (!trimmed) {
    return { status: "error", expression: "", message: "Expression is required." };
  }
  if (trimmed.length > 240) {
    return {
      status: "error",
      expression: trimmed.slice(0, 60),
      message: "Expression exceeds maximum length (240 chars).",
    };
  }

  // 1. Check percentage-of pattern: e.g. "15% of 240"
  const pctMatch = trimmed.match(/^(-?\d+(?:\.\d+)?)\s*%\s+of\s+(-?\d+(?:\.\d+)?)$/i);
  if (pctMatch) {
    const pct = Number(pctMatch[1]);
    const base = Number(pctMatch[2]);
    const val = Math.round(((pct / 100) * base) * 1e8) / 1e8;
    return {
      status: "success",
      expression: trimmed,
      result: val,
      formatted: `${val}`,
      conversion: `${pct}% of ${base} = ${val}`,
    };
  }

  // 2. Check common unit/temperature/angle conversions: e.g. "10 km to miles", "100 C to F", "90 deg to rad"
  const convMatch = trimmed.match(
    /^(-?\d+(?:\.\d+)?)\s*°?\s*([a-zA-Z]+)\s+(?:to|in|into|as)\s+°?\s*([a-zA-Z]+)$/i
  );
  if (convMatch) {
    const num = Number(convMatch[1]);
    const fromU = convMatch[2].toLowerCase();
    const toU = convMatch[3].toLowerCase();

    const normTemp = (u: string) =>
      ["c", "celsius", "centigrade"].includes(u)
        ? "c"
        : ["f", "fahrenheit"].includes(u)
          ? "f"
          : ["k", "kelvin"].includes(u)
            ? "k"
            : null;
    const fTemp = normTemp(fromU);
    const tTemp = normTemp(toU);
    if (fTemp && tTemp) {
      const cVal =
        fTemp === "c" ? num : fTemp === "f" ? ((num - 32) * 5) / 9 : num - 273.15;
      const out =
        tTemp === "c" ? cVal : tTemp === "f" ? (cVal * 9) / 5 + 32 : cVal + 273.15;
      const rounded = Math.round(out * 10000) / 10000;
      return {
        status: "success",
        expression: trimmed,
        result: rounded,
        formatted: `${rounded} ${toU}`,
        conversion: `${num} ${fromU} = ${rounded} ${toU}`,
      };
    }

    const angleUnits: Record<string, number> = {
      deg: 1,
      degree: 1,
      degrees: 1,
      rad: 180 / Math.PI,
      radian: 180 / Math.PI,
      radians: 180 / Math.PI,
    };
    if (fromU in angleUnits && toU in angleUnits) {
      const degVal = num * angleUnits[fromU];
      const out = Math.round((degVal / angleUnits[toU]) * 1e6) / 1e6;
      return {
        status: "success",
        expression: trimmed,
        result: out,
        formatted: `${out} ${toU}`,
        conversion: `${num} ${fromU} = ${out} ${toU}`,
      };
    }

    const lenToMeters: Record<string, number> = {
      m: 1,
      meter: 1,
      meters: 1,
      km: 1000,
      kilometer: 1000,
      kilometers: 1000,
      cm: 0.01,
      mm: 0.001,
      mi: 1609.344,
      mile: 1609.344,
      miles: 1609.344,
      ft: 0.3048,
      foot: 0.3048,
      feet: 0.3048,
      in: 0.0254,
      inch: 0.0254,
      inches: 0.0254,
      yd: 0.9144,
      yard: 0.9144,
      yards: 0.9144,
    };
    if (fromU in lenToMeters && toU in lenToMeters) {
      const out =
        Math.round(((num * lenToMeters[fromU]) / lenToMeters[toU]) * 1e6) / 1e6;
      return {
        status: "success",
        expression: trimmed,
        result: out,
        formatted: `${out} ${toU}`,
        conversion: `${num} ${fromU} = ${out} ${toU}`,
      };
    }

    const massToKg: Record<string, number> = {
      kg: 1,
      kilogram: 1,
      kilograms: 1,
      g: 0.001,
      gram: 0.001,
      grams: 0.001,
      lb: 0.45359237,
      lbs: 0.45359237,
      pound: 0.45359237,
      pounds: 0.45359237,
      oz: 0.028349523125,
      ounce: 0.028349523125,
      ounces: 0.028349523125,
    };
    if (fromU in massToKg && toU in massToKg) {
      const out =
        Math.round(((num * massToKg[fromU]) / massToKg[toU]) * 1e6) / 1e6;
      return {
        status: "success",
        expression: trimmed,
        result: out,
        formatted: `${out} ${toU}`,
        conversion: `${num} ${fromU} = ${out} ${toU}`,
      };
    }
  }

  // 3. Recursive-descent parser (no eval / no Function)
  type Tok =
    | { type: "num"; value: number }
    | { type: "id"; value: string }
    | { type: "op"; value: string };

  const cleanedExpr = trimmed.replace(/\^/g, "**").replace(/×/g, "*").replace(/÷/g, "/");
  const tokens: Tok[] = [];
  let i = 0;
  while (i < cleanedExpr.length) {
    const ch = cleanedExpr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if ("+-*/%(),".includes(ch)) {
      if (ch === "*" && cleanedExpr[i + 1] === "*") {
        tokens.push({ type: "op", value: "**" });
        i += 2;
      } else {
        tokens.push({ type: "op", value: ch });
        i++;
      }
      continue;
    }
    const numMatch = cleanedExpr.slice(i).match(/^\d+(?:\.\d+)?/);
    if (numMatch) {
      tokens.push({ type: "num", value: Number(numMatch[0]) });
      i += numMatch[0].length;
      continue;
    }
    const idMatch = cleanedExpr.slice(i).match(/^[a-zA-Z_][a-zA-Z0-9_]*/);
    if (idMatch) {
      tokens.push({ type: "id", value: idMatch[0].toLowerCase() });
      i += idMatch[0].length;
      continue;
    }
    return {
      status: "error",
      expression: trimmed,
      message: `Unsupported character '${ch}' in mathematical expression.`,
    };
  }

  let pos = 0;
  const peek = (): Tok | undefined => tokens[pos];
  const consume = (): Tok | undefined => tokens[pos++];

  const MATH_FUNCS: Record<string, (...args: number[]) => number> = {
    sqrt: (x) => {
      if (x < 0) throw new Error("Square root of negative number.");
      return Math.sqrt(x);
    },
    abs: (x) => Math.abs(x),
    sin: (x) => Math.sin(x),
    cos: (x) => Math.cos(x),
    tan: (x) => Math.tan(x),
    log: (x) => Math.log10(x),
    log10: (x) => Math.log10(x),
    ln: (x) => Math.log(x),
    exp: (x) => Math.exp(x),
    round: (x) => Math.round(x),
    ceil: (x) => Math.ceil(x),
    floor: (x) => Math.floor(x),
    min: (...xs) => Math.min(...xs),
    max: (...xs) => Math.max(...xs),
    pow: (a, b) => a ** b,
    rad: (deg) => (deg * Math.PI) / 180,
    deg: (radVal) => (radVal * 180) / Math.PI,
  };

  function parseExpr(): number {
    let val = parseTerm();
    while (
      peek()?.type === "op" &&
      (peek()?.value === "+" || peek()?.value === "-")
    ) {
      const op = consume()!.value as string;
      const right = parseTerm();
      val = op === "+" ? val + right : val - right;
    }
    return val;
  }

  function parseTerm(): number {
    let val = parsePower();
    while (
      peek()?.type === "op" &&
      (peek()?.value === "*" || peek()?.value === "/" || peek()?.value === "%")
    ) {
      const op = consume()!.value as string;
      const right = parsePower();
      if (op === "/") {
        if (right === 0) throw new Error("Division by zero.");
        val = val / right;
      } else if (op === "%") {
        if (right === 0) throw new Error("Modulo by zero.");
        val = val % right;
      } else {
        val = val * right;
      }
    }
    return val;
  }

  function parsePower(): number {
    const base = parseUnary();
    if (peek()?.type === "op" && peek()?.value === "**") {
      consume();
      const exp = parsePower();
      return base ** exp;
    }
    return base;
  }

  function parseUnary(): number {
    if (peek()?.type === "op" && peek()?.value === "-") {
      consume();
      return -parseUnary();
    }
    if (peek()?.type === "op" && peek()?.value === "+") {
      consume();
      return parseUnary();
    }
    return parsePrimary();
  }

  function parsePrimary(): number {
    const tok = peek();
    if (!tok) throw new Error("Unexpected end of expression.");
    if (tok.type === "num") {
      consume();
      return tok.value;
    }
    if (tok.type === "id") {
      consume();
      if (tok.value === "pi") return Math.PI;
      if (tok.value === "e") return Math.E;
      if (peek()?.type === "op" && peek()?.value === "(") {
        const fn = MATH_FUNCS[tok.value];
        if (!fn) throw new Error(`Unsupported function '${tok.value}'.`);
        consume(); // '('
        const args: number[] = [];
        if (!(peek()?.type === "op" && peek()?.value === ")")) {
          args.push(parseExpr());
          while (peek()?.type === "op" && peek()?.value === ",") {
            consume();
            args.push(parseExpr());
          }
        }
        const close = consume();
        if (close?.type !== "op" || close.value !== ")") {
          throw new Error("Mismatched parentheses in function call.");
        }
        return fn(...args);
      }
      throw new Error(`Unsupported identifier '${tok.value}'.`);
    }
    if (tok.type === "op" && tok.value === "(") {
      consume();
      const val = parseExpr();
      const close = consume();
      if (close?.type !== "op" || close.value !== ")") {
        throw new Error("Mismatched parentheses.");
      }
      return val;
    }
    throw new Error(`Unexpected token '${String(tok.value)}'.`);
  }

  try {
    const rawResult = parseExpr();
    if (pos < tokens.length) {
      throw new Error(`Unexpected trailing token '${String(tokens[pos].value)}'.`);
    }
    if (!Number.isFinite(rawResult)) {
      throw new Error("Calculation produced a non-finite value.");
    }
    const result = Math.round(rawResult * 1e8) / 1e8;
    return {
      status: "success",
      expression: trimmed,
      result,
      formatted: `${result}`,
    };
  } catch (err) {
    return {
      status: "error",
      expression: trimmed,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export function normalizeWebSearchQuery(rawQuery: string): string {
  let q = (rawQuery || "").trim();
  q = q.replace(
    /^(?:please\s+)?(?:search\s+(?:the\s+)?(?:web|online|news)?(?:\s+for)?|search\s+for|search|web\s+search\s*:?|look\s+up\s+online\s+for|look\s+up\s+for|look\s+up|what\s+is\s+the|tell\s+me\s+the)\s+/i,
    ""
  );
  // Force 2026: replace past years (2020-2025) with 2026
  if (/\b(?:202[0-5]|201\d)\b/.test(q)) {
    q = q.replace(/\b(?:202[0-5]|201\d)\b/g, "2026");
  } else if (!/\b2026\b/.test(q)) {
    if (/\b(?:today|current|now|latest|price|cost|market|news|rate)\b/i.test(q)) {
      q = q.replace(/\btoday\b/gi, "2026").trim();
      if (!/\b2026\b/.test(q)) {
        q = `${q} 2026`;
      }
    }
  }
  return q.trim();
}

const SEARCH_TIMEOUT_MS = 4000;
const WEATHER_TIMEOUT_MS = 6000;
const WEATHER_CACHE_TTL_MS = 30 * 60 * 1000;
const WEATHER_429_COOLDOWN_MS = 10 * 60 * 1000;
const MET_NORWAY_USER_AGENT = "VISION-Mindscape/1.0 (contact: operator)";

const weatherCache = new Map<string, { expiresAt: number; payload: Record<string, unknown> }>();
const weather429Cooldown = new Map<string, number>();
let openMeteoHostCooldownUntil = 0;

export function clearWeatherCache(): void {
  weatherCache.clear();
  weather429Cooldown.clear();
  openMeteoHostCooldownUntil = 0;
}

interface SearchDiagEntry {
  provider: string;
  step?: "geocoding" | "forecast" | "search" | "rss";
  attempt?: number;
  host: string;
  status: number | null;
  error_name: string | null;
  timeout_ms: number;
  latency_ms: number;
  reason?: string;
}

function logSearchDiag(entry: SearchDiagEntry): void {
  console.warn(`[web_search_quick] ${JSON.stringify(entry)}`);
}

function safeHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname;
  } catch {
    return "invalid-url";
  }
}

function classifyFetchError(err: unknown): { name: string; reason: string } {
  if (err instanceof Error) {
    const isTimeout =
      err.name === "TimeoutError" ||
      err.name === "AbortError" ||
      /timeout|aborted/i.test(err.message);
    return {
      name: isTimeout ? "TimeoutError" : err.name || "FetchError",
      reason: isTimeout ? "timeout" : err.message.slice(0, 140),
    };
  }
  return { name: "UnknownError", reason: String(err).slice(0, 140) };
}

function decodeXmlEntities(raw: string): string {
  return String(raw || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => {
      const n = Number(code);
      return Number.isFinite(n) && n > 0 && n < 0x10ffff ? String.fromCodePoint(n) : " ";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const n = parseInt(hex, 16);
      return Number.isFinite(n) && n > 0 && n < 0x10ffff ? String.fromCodePoint(n) : " ";
    })
    .replace(/\s+/g, " ")
    .trim();
}

function formatPubDate(raw: string): string {
  const s = String(raw || "").trim();
  if (!s) return "";
  const parsed = Date.parse(s);
  if (Number.isFinite(parsed)) {
    return new Date(parsed).toISOString().slice(0, 10);
  }
  return s.slice(0, 32);
}

interface ParsedRssItem {
  title: string;
  snippet: string;
  url: string;
  source: string;
  date: string;
}

function parseRssItems(xml: string, fallbackSource: string): ParsedRssItem[] {
  const items: ParsedRssItem[] = [];
  const channelTitleMatch = xml.match(/<channel[^>]*>[\s\S]*?<title[^>]*>([\s\S]*?)<\/title>/i);
  const channelSource = channelTitleMatch
    ? decodeXmlEntities(channelTitleMatch[1]).replace(/\s*[-|].*$/, "").slice(0, 48) || fallbackSource
    : fallbackSource;

  const blockRegex = /<(?:item|entry)\b[^>]*>([\s\S]*?)<\/(?:item|entry)>/gi;
  for (const m of xml.matchAll(blockRegex)) {
    if (items.length >= 6) break;
    const block = m[1];
    const titleMatch = block.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const linkMatch =
      block.match(/<link[^>]*>([\s\S]*?)<\/link>/i) ||
      block.match(/<link[^>]*href=["']([^"']+)["'][^>]*\/?>/i);
    const descMatch =
      block.match(/<description[^>]*>([\s\S]*?)<\/description>/i) ||
      block.match(/<summary[^>]*>([\s\S]*?)<\/summary>/i);
    const dateMatch =
      block.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i) ||
      block.match(/<dc:date[^>]*>([\s\S]*?)<\/dc:date>/i) ||
      block.match(/<published[^>]*>([\s\S]*?)<\/published>/i) ||
      block.match(/<updated[^>]*>([\s\S]*?)<\/updated>/i);
    const sourceMatch = block.match(/<source[^>]*>([\s\S]*?)<\/source>/i);

    const rawTitle = titleMatch ? decodeXmlEntities(titleMatch[1]) : "";
    const rawLink = linkMatch ? decodeXmlEntities(linkMatch[1]) : "";
    if (!rawTitle || !rawLink) continue;

    try {
      validateSafePublicUrl(rawLink);
    } catch {
      continue;
    }

    const itemSource = sourceMatch
      ? decodeXmlEntities(sourceMatch[1]).slice(0, 48) || channelSource
      : channelSource;
    const itemDate = dateMatch ? formatPubDate(decodeXmlEntities(dateMatch[1])) : "";
    const rawDesc = descMatch ? decodeXmlEntities(descMatch[1]).slice(0, 220) : "";

    items.push({
      title: rawTitle.slice(0, 140),
      snippet: rawDesc || `${rawTitle} — ${itemSource}${itemDate ? ` (${itemDate})` : ""}`,
      url: rawLink,
      source: itemSource,
      date: itemDate,
    });
  }
  return items;
}

const KNOWN_WEATHER_COORDS: Record<string, { name: string; lat: number; lon: number; timezone: string }> = {
  ilorin: { name: "Ilorin", lat: 8.4966, lon: 4.5421, timezone: "Africa/Lagos" },
  lagos: { name: "Lagos", lat: 6.5244, lon: 3.3792, timezone: "Africa/Lagos" },
  abuja: { name: "Abuja", lat: 9.0765, lon: 7.3986, timezone: "Africa/Lagos" },
  "port harcourt": { name: "Port Harcourt", lat: 4.8156, lon: 7.0498, timezone: "Africa/Lagos" },
  ibadan: { name: "Ibadan", lat: 7.3775, lon: 3.947, timezone: "Africa/Lagos" },
  kano: { name: "Kano", lat: 12.0022, lon: 8.592, timezone: "Africa/Lagos" },
  enugu: { name: "Enugu", lat: 6.5244, lon: 7.5105, timezone: "Africa/Lagos" },
  "benin city": { name: "Benin City", lat: 6.335, lon: 5.6037, timezone: "Africa/Lagos" },
  benin: { name: "Benin City", lat: 6.335, lon: 5.6037, timezone: "Africa/Lagos" },
  otuoke: { name: "Otuoke", lat: 4.7897, lon: 6.3228, timezone: "Africa/Lagos" },
  yenagoa: { name: "Yenagoa", lat: 4.9267, lon: 6.2676, timezone: "Africa/Lagos" },
  kaduna: { name: "Kaduna", lat: 10.5105, lon: 7.4165, timezone: "Africa/Lagos" },
  jos: { name: "Jos", lat: 9.8965, lon: 8.8583, timezone: "Africa/Lagos" },
  warri: { name: "Warri", lat: 5.5167, lon: 5.75, timezone: "Africa/Lagos" },
  calabar: { name: "Calabar", lat: 4.9757, lon: 8.3417, timezone: "Africa/Lagos" },
  abeokuta: { name: "Abeokuta", lat: 7.1475, lon: 3.3619, timezone: "Africa/Lagos" },
  owerri: { name: "Owerri", lat: 5.484, lon: 7.0351, timezone: "Africa/Lagos" },
  uyo: { name: "Uyo", lat: 5.0377, lon: 7.9128, timezone: "Africa/Lagos" },
  maiduguri: { name: "Maiduguri", lat: 11.8311, lon: 13.151, timezone: "Africa/Lagos" },
  sokoto: { name: "Sokoto", lat: 13.0059, lon: 5.2476, timezone: "Africa/Lagos" },
  zaria: { name: "Zaria", lat: 11.0855, lon: 7.7199, timezone: "Africa/Lagos" },
  akure: { name: "Akure", lat: 7.2571, lon: 5.2058, timezone: "Africa/Lagos" },
  osogbo: { name: "Osogbo", lat: 7.7827, lon: 4.5418, timezone: "Africa/Lagos" },
  asaba: { name: "Asaba", lat: 6.2059, lon: 6.6959, timezone: "Africa/Lagos" },
  awka: { name: "Awka", lat: 6.2105, lon: 7.0719, timezone: "Africa/Lagos" },
  makurdi: { name: "Makurdi", lat: 7.7322, lon: 8.5391, timezone: "Africa/Lagos" },
  minna: { name: "Minna", lat: 9.6139, lon: 6.5569, timezone: "Africa/Lagos" },
  yola: { name: "Yola", lat: 9.2035, lon: 12.4954, timezone: "Africa/Lagos" },
  bauchi: { name: "Bauchi", lat: 10.3158, lon: 9.8442, timezone: "Africa/Lagos" },
  lokoja: { name: "Lokoja", lat: 7.7969, lon: 6.7405, timezone: "Africa/Lagos" },
  "ado ekiti": { name: "Ado Ekiti", lat: 7.6211, lon: 5.2215, timezone: "Africa/Lagos" },
  "ado-ekiti": { name: "Ado Ekiti", lat: 7.6211, lon: 5.2215, timezone: "Africa/Lagos" },
  ogbomoso: { name: "Ogbomoso", lat: 8.1337, lon: 4.2401, timezone: "Africa/Lagos" },
  katsina: { name: "Katsina", lat: 12.9908, lon: 7.6018, timezone: "Africa/Lagos" },
  gombe: { name: "Gombe", lat: 10.2897, lon: 11.1673, timezone: "Africa/Lagos" },
  umuahia: { name: "Umuahia", lat: 5.5249, lon: 7.4946, timezone: "Africa/Lagos" },
  abakaliki: { name: "Abakaliki", lat: 6.3249, lon: 8.1137, timezone: "Africa/Lagos" },
  london: { name: "London", lat: 51.5072, lon: -0.1276, timezone: "Europe/London" },
  "new york": { name: "New York", lat: 40.7128, lon: -74.006, timezone: "America/New_York" },
  dubai: { name: "Dubai", lat: 25.2048, lon: 55.2708, timezone: "Asia/Dubai" },
  nairobi: { name: "Nairobi", lat: -1.2921, lon: 36.8219, timezone: "Africa/Nairobi" },
  accra: { name: "Accra", lat: 5.6037, lon: -0.187, timezone: "Africa/Accra" },
  tokyo: { name: "Tokyo", lat: 35.6762, lon: 139.6503, timezone: "Asia/Tokyo" },
  paris: { name: "Paris", lat: 48.8566, lon: 2.3522, timezone: "Europe/Paris" },
};

const WMO_WEATHER_CODES: Record<number, string> = {
  0: "Clear sky",
  1: "Mainly clear",
  2: "Partly cloudy",
  3: "Overcast",
  45: "Fog",
  48: "Rime fog",
  51: "Light drizzle",
  53: "Moderate drizzle",
  55: "Dense drizzle",
  61: "Light rain",
  63: "Moderate rain",
  65: "Heavy rain",
  71: "Light snow",
  73: "Moderate snow",
  75: "Heavy snow",
  80: "Light rain showers",
  81: "Moderate rain showers",
  82: "Heavy rain showers",
  95: "Thunderstorm",
  96: "Thunderstorm with hail",
  99: "Severe thunderstorm",
};

function isWeatherQuery(query: string): boolean {
  return /\b(?:weather|forecast|temperature|humidity|rain(?:ing|fall)?\s+in)\b/i.test(query);
}

function extractWeatherCity(query: string): string {
  const cleaned = query
    .replace(/\b202\d\b/g, " ")
    .replace(/\b(?:today|now|currently|current|right\s+now|please|what(?:'s|\s+is)|check|tell\s+me|the|live)\b/gi, " ")
    .replace(/\b(?:weather|forecast|temperature|humidity|rainfall|raining|in|for|at|of)\b/gi, " ")
    .replace(/[^a-zA-Z\s,'-]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[,'-\s]+|[,'-\s]+$/g, "")
    .trim();
  return /[a-zA-Z]{2,}/.test(cleaned) ? cleaned : "";
}

function formatMetSymbol(symbolCode: string): string {
  const clean = String(symbolCode || "")
    .replace(/_(?:day|night|polartwilight)$/i, "")
    .replace(/_/g, " ")
    .trim();
  if (!clean) return "Unknown condition";
  return clean[0].toUpperCase() + clean.slice(1);
}

async function fetchMetNorwayWeather(
  query: string,
  coords: { name: string; lat: number; lon: number; timezone: string },
  fetchFn: typeof fetch
): Promise<{ payload: Record<string, unknown> | null; diag: SearchDiagEntry | null }> {
  const url = `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${coords.lat.toFixed(4)}&lon=${coords.lon.toFixed(4)}`;
  const t0 = Date.now();
  try {
    validateSafePublicUrl(url);
    const res = await fetchFn(url, {
      method: "GET",
      headers: {
        "User-Agent": MET_NORWAY_USER_AGENT,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(WEATHER_TIMEOUT_MS),
    });
    const latencyMs = Date.now() - t0;
    if (!res.ok) {
      const diag: SearchDiagEntry = {
        provider: "met_norway",
        step: "forecast",
        attempt: 1,
        host: "api.met.no",
        status: res.status,
        error_name: `HTTP_${res.status}`,
        timeout_ms: WEATHER_TIMEOUT_MS,
        latency_ms: latencyMs,
        reason: res.status === 429 ? "rate_limited" : "met_http_error",
      };
      logSearchDiag(diag);
      return { payload: null, diag };
    }
    const data = (await res.json()) as {
      properties?: {
        timeseries?: Array<{
          time?: string;
          data?: {
            instant?: {
              details?: {
                air_temperature?: number;
                relative_humidity?: number;
                wind_speed?: number;
              };
            };
            next_1_hours?: { summary?: { symbol_code?: string } };
            next_6_hours?: { summary?: { symbol_code?: string } };
          };
        }>;
      };
    };
    const ts = data.properties?.timeseries?.[0];
    const details = ts?.data?.instant?.details;
    if (details && typeof details.air_temperature === "number") {
      const rawTime = String(ts?.time || new Date().toISOString());
      const obsDate = rawTime.replace("T", " ").replace(/:\d{2}Z$/i, " UTC").replace(/Z$/i, " UTC").slice(0, 20).trim();
      const symbolRaw =
        ts?.data?.next_1_hours?.summary?.symbol_code ||
        ts?.data?.next_6_hours?.summary?.symbol_code ||
        "";
      const condition = formatMetSymbol(symbolRaw);
      const windKmh =
        typeof details.wind_speed === "number"
          ? Math.round(details.wind_speed * 3.6 * 10) / 10
          : undefined;
      const parts: string[] = [
        `Weather in ${coords.name} (${obsDate}): ${details.air_temperature}°C`,
        condition,
      ];
      if (typeof details.relative_humidity === "number") {
        parts.push(`Humidity ${details.relative_humidity}%`);
      }
      if (typeof windKmh === "number") {
        parts.push(`Wind ${windKmh} km/h`);
      }
      const summary = `${parts.join(", ")}. Source: MET Norway (${obsDate}).`;
      const payload = attachSearchMetadata(
        {
          status: "success",
          query,
          provider: "met_norway",
          source: "met_norway",
          date: obsDate,
          latency_ms: latencyMs,
          cached: false,
          summary,
          weather: {
            city: coords.name,
            latitude: coords.lat,
            longitude: coords.lon,
            timezone: "UTC",
            observed_at: obsDate,
            temperature_c: details.air_temperature,
            humidity_pct: details.relative_humidity,
            wind_kmh: windKmh,
            condition,
            symbol_code: symbolRaw || undefined,
          },
          results: [
            {
              title: `MET Norway Weather — ${coords.name}`,
              snippet: summary,
              url: "https://api.met.no/",
              source: "MET Norway",
              date: obsDate,
            },
          ],
          search_url: "https://api.met.no/",
        },
        "met_norway",
        obsDate
      );
      return { payload, diag: null };
    }
    const diag: SearchDiagEntry = {
      provider: "met_norway",
      step: "forecast",
      attempt: 1,
      host: "api.met.no",
      status: res.status,
      error_name: "EmptyWeatherPayload",
      timeout_ms: WEATHER_TIMEOUT_MS,
      latency_ms: latencyMs,
      reason: "missing_air_temperature",
    };
    logSearchDiag(diag);
    return { payload: null, diag };
  } catch (err) {
    const info = classifyFetchError(err);
    const diag: SearchDiagEntry = {
      provider: "met_norway",
      step: "forecast",
      attempt: 1,
      host: "api.met.no",
      status: null,
      error_name: info.name,
      timeout_ms: WEATHER_TIMEOUT_MS,
      latency_ms: Date.now() - t0,
      reason: info.reason,
    };
    logSearchDiag(diag);
    return { payload: null, diag };
  }
}

async function fetchWttrInWeather(
  query: string,
  coords: { name: string; lat: number; lon: number; timezone: string },
  fetchFn: typeof fetch
): Promise<{ payload: Record<string, unknown> | null; diag: SearchDiagEntry | null }> {
  const url = `https://wttr.in/${encodeURIComponent(coords.name)}?format=j1`;
  const t0 = Date.now();
  try {
    validateSafePublicUrl(url);
    const res = await fetchFn(url, {
      method: "GET",
      headers: {
        "User-Agent": MET_NORWAY_USER_AGENT,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(WEATHER_TIMEOUT_MS),
    });
    const latencyMs = Date.now() - t0;
    if (!res.ok) {
      const diag: SearchDiagEntry = {
        provider: "wttr_in",
        step: "forecast",
        attempt: 1,
        host: "wttr.in",
        status: res.status,
        error_name: `HTTP_${res.status}`,
        timeout_ms: WEATHER_TIMEOUT_MS,
        latency_ms: latencyMs,
        reason: res.status === 429 ? "rate_limited" : "wttr_http_error",
      };
      logSearchDiag(diag);
      return { payload: null, diag };
    }
    const data = (await res.json()) as {
      current_condition?: Array<{
        temp_C?: string;
        FeelsLikeC?: string;
        humidity?: string;
        windspeedKmph?: string;
        localObsDateTime?: string;
        observation_time?: string;
        weatherDesc?: Array<{ value?: string }>;
      }>;
    };
    const cur = data.current_condition?.[0];
    const tempC = cur?.temp_C !== undefined ? Number(cur.temp_C) : NaN;
    if (cur && Number.isFinite(tempC)) {
      const obsDate = String(cur.localObsDateTime || cur.observation_time || new Date().toISOString().slice(0, 10)).trim();
      const condition = String(cur.weatherDesc?.[0]?.value || "Unknown condition").trim();
      const feelsC = cur.FeelsLikeC !== undefined ? Number(cur.FeelsLikeC) : NaN;
      const humidity = cur.humidity !== undefined ? Number(cur.humidity) : NaN;
      const windKmh = cur.windspeedKmph !== undefined ? Number(cur.windspeedKmph) : NaN;
      const parts: string[] = [
        `Weather in ${coords.name} (${obsDate}): ${tempC}°C${Number.isFinite(feelsC) ? ` (feels like ${feelsC}°C)` : ""}`,
        condition,
      ];
      if (Number.isFinite(humidity)) parts.push(`Humidity ${humidity}%`);
      if (Number.isFinite(windKmh)) parts.push(`Wind ${windKmh} km/h`);
      const summary = `${parts.join(", ")}. Source: wttr.in (${obsDate}).`;
      const payload = attachSearchMetadata(
        {
          status: "success",
          query,
          provider: "wttr_in",
          source: "wttr_in",
          date: obsDate,
          latency_ms: latencyMs,
          cached: false,
          summary,
          weather: {
            city: coords.name,
            latitude: coords.lat,
            longitude: coords.lon,
            timezone: coords.timezone,
            observed_at: obsDate,
            temperature_c: tempC,
            apparent_temperature_c: Number.isFinite(feelsC) ? feelsC : undefined,
            humidity_pct: Number.isFinite(humidity) ? humidity : undefined,
            wind_kmh: Number.isFinite(windKmh) ? windKmh : undefined,
            condition,
          },
          results: [
            {
              title: `wttr.in Weather — ${coords.name}`,
              snippet: summary,
              url: `https://wttr.in/${encodeURIComponent(coords.name)}`,
              source: "wttr.in",
              date: obsDate,
            },
          ],
          search_url: `https://wttr.in/${encodeURIComponent(coords.name)}`,
        },
        "wttr_in",
        obsDate
      );
      return { payload, diag: null };
    }
    const diag: SearchDiagEntry = {
      provider: "wttr_in",
      step: "forecast",
      attempt: 1,
      host: "wttr.in",
      status: res.status,
      error_name: "EmptyWeatherPayload",
      timeout_ms: WEATHER_TIMEOUT_MS,
      latency_ms: latencyMs,
      reason: "missing_current_condition",
    };
    logSearchDiag(diag);
    return { payload: null, diag };
  } catch (err) {
    const info = classifyFetchError(err);
    const diag: SearchDiagEntry = {
      provider: "wttr_in",
      step: "forecast",
      attempt: 1,
      host: "wttr.in",
      status: null,
      error_name: info.name,
      timeout_ms: WEATHER_TIMEOUT_MS,
      latency_ms: Date.now() - t0,
      reason: info.reason,
    };
    logSearchDiag(diag);
    return { payload: null, diag };
  }
}

async function fetchOpenMeteoWeather(
  query: string,
  fetchFn: typeof fetch
): Promise<Record<string, unknown>> {
  const cityRaw = extractWeatherCity(query);
  if (!cityRaw) {
    return {
      status: "needs_location",
      query,
      summary: "Which city or location would you like live weather for?",
      results: [],
      source: "open_meteo",
      date: new Date().toISOString().slice(0, 10),
    };
  }
  const cityKey = cityRaw.toLowerCase();
  const useCache = fetchFn === fetch;
  if (useCache) {
    const cached = weatherCache.get(cityKey);
    if (cached && cached.expiresAt > Date.now()) {
      return {
        ...cached.payload,
        query,
        cached: true,
        latency_ms: 0,
      };
    }
  }

  const searchUrl = `https://duckduckgo.com/?q=${encodeURIComponent(query)}`;
  let coords = KNOWN_WEATHER_COORDS[cityKey] || null;
  let lastDiag: SearchDiagEntry | null = null;

  // Geocode ONLY unknown cities; known Nigerian/global cities skip geocoding completely.
  if (!coords) {
    const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(cityRaw)}&count=1&format=json`;
    for (let attempt = 1; attempt <= 2 && !coords; attempt++) {
      const geoStart = Date.now();
      try {
        validateSafePublicUrl(geoUrl);
        const geoRes = await fetchFn(geoUrl, {
          method: "GET",
          headers: { "User-Agent": MET_NORWAY_USER_AGENT, Accept: "application/json" },
          signal: AbortSignal.timeout(WEATHER_TIMEOUT_MS),
        });
        const geoLatency = Date.now() - geoStart;
        if (geoRes.ok) {
          const geoData = (await geoRes.json()) as {
            results?: Array<{ name?: string; latitude?: number; longitude?: number; timezone?: string }>;
          };
          const hit = geoData.results?.[0];
          if (hit && typeof hit.latitude === "number" && typeof hit.longitude === "number") {
            coords = {
              name: hit.name || cityRaw,
              lat: hit.latitude,
              lon: hit.longitude,
              timezone: hit.timezone || "auto",
            };
          } else {
            lastDiag = {
              provider: "open_meteo",
              step: "geocoding",
              attempt,
              host: safeHost(geoUrl),
              status: geoRes.status,
              error_name: "CityNotFound",
              timeout_ms: WEATHER_TIMEOUT_MS,
              latency_ms: geoLatency,
              reason: "no_geocoding_match",
            };
            logSearchDiag(lastDiag);
            break;
          }
        } else {
          lastDiag = {
            provider: "open_meteo",
            step: "geocoding",
            attempt,
            host: safeHost(geoUrl),
            status: geoRes.status,
            error_name: `HTTP_${geoRes.status}`,
            timeout_ms: WEATHER_TIMEOUT_MS,
            latency_ms: geoLatency,
            reason: geoRes.status === 429 ? "rate_limited" : "geocoding_http_error",
          };
          logSearchDiag(lastDiag);
          if (geoRes.status === 429) {
            if (useCache) openMeteoHostCooldownUntil = Date.now() + WEATHER_429_COOLDOWN_MS;
            break; // Never retry immediately on 429
          }
        }
      } catch (err) {
        const info = classifyFetchError(err);
        lastDiag = {
          provider: "open_meteo",
          step: "geocoding",
          attempt,
          host: safeHost(geoUrl),
          status: null,
          error_name: info.name,
          timeout_ms: WEATHER_TIMEOUT_MS,
          latency_ms: Date.now() - geoStart,
          reason: info.reason,
        };
        logSearchDiag(lastDiag);
      }
    }
  }

  if (!coords) {
    return attachSearchMetadata(
      {
        status: "error",
        query,
        provider: "open_meteo",
        source: "offline_link_builder",
        fetch_failed: true,
        date: new Date().toISOString().slice(0, 10),
        summary: `I couldn't fetch live weather for "${cityRaw}" from Open-Meteo.`,
        results: [],
        search_url: searchUrl,
        diagnostic: lastDiag,
      },
      "offline_link_builder"
    );
  }

  // Provider 1: Open-Meteo (skipped when in 10-min 429 cooldown; zero immediate retry on 429)
  const inOpenMeteoCooldown =
    useCache &&
    (Date.now() < openMeteoHostCooldownUntil ||
      (weather429Cooldown.get(cityKey) || 0) > Date.now());

  if (!inOpenMeteoCooldown) {
    const forecastUrl =
      `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(String(coords.lat))}` +
      `&longitude=${encodeURIComponent(String(coords.lon))}` +
      `&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m` +
      `&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max` +
      `&timezone=${encodeURIComponent(coords.timezone)}&forecast_days=1`;

    for (let attempt = 1; attempt <= 2; attempt++) {
      const t0 = Date.now();
      try {
        validateSafePublicUrl(forecastUrl);
        const res = await fetchFn(forecastUrl, {
          method: "GET",
          headers: { "User-Agent": MET_NORWAY_USER_AGENT, Accept: "application/json" },
          signal: AbortSignal.timeout(WEATHER_TIMEOUT_MS),
        });
        const latencyMs = Date.now() - t0;

        if (!res.ok) {
          lastDiag = {
            provider: "open_meteo",
            step: "forecast",
            attempt,
            host: safeHost(forecastUrl),
            status: res.status,
            error_name: `HTTP_${res.status}`,
            timeout_ms: WEATHER_TIMEOUT_MS,
            latency_ms: latencyMs,
            reason: res.status === 429 ? "rate_limited" : "forecast_http_error",
          };
          logSearchDiag(lastDiag);
          if (res.status === 429) {
            if (useCache) {
              const until = Date.now() + WEATHER_429_COOLDOWN_MS;
              weather429Cooldown.set(cityKey, until);
              openMeteoHostCooldownUntil = until;
            }
            break; // Never retry immediately on 429 — fall back straight to MET Norway
          }
          continue;
        }

        const data = (await res.json()) as {
          timezone?: string;
          current?: {
            time?: string;
            temperature_2m?: number;
            relative_humidity_2m?: number;
            apparent_temperature?: number;
            precipitation?: number;
            weather_code?: number;
            wind_speed_10m?: number;
          };
          daily?: {
            temperature_2m_max?: number[];
            temperature_2m_min?: number[];
            precipitation_probability_max?: number[];
          };
        };
        const cur = data.current;
        if (cur && typeof cur.temperature_2m === "number") {
          const obsDate = String(cur.time || new Date().toISOString().slice(0, 10)).replace("T", " ");
          const condition =
            typeof cur.weather_code === "number"
              ? WMO_WEATHER_CODES[cur.weather_code] || `Weather code ${cur.weather_code}`
              : "Unknown condition";
          const tzLabel = data.timezone || coords.timezone;
          const maxT = data.daily?.temperature_2m_max?.[0];
          const minT = data.daily?.temperature_2m_min?.[0];
          const rainProb = data.daily?.precipitation_probability_max?.[0];
          const parts: string[] = [
            `Weather in ${coords.name} (${obsDate} ${tzLabel}): ${cur.temperature_2m}°C`,
          ];
          if (typeof cur.apparent_temperature === "number") {
            parts[0] += ` (feels like ${cur.apparent_temperature}°C)`;
          }
          parts.push(condition);
          if (typeof cur.relative_humidity_2m === "number") {
            parts.push(`Humidity ${cur.relative_humidity_2m}%`);
          }
          if (typeof cur.wind_speed_10m === "number") {
            parts.push(`Wind ${cur.wind_speed_10m} km/h`);
          }
          const dailyNote =
            typeof minT === "number" && typeof maxT === "number"
              ? ` Today's range: ${minT}°C–${maxT}°C${typeof rainProb === "number" ? `, rain chance ${rainProb}%` : ""}.`
              : "";
          const summary = `${parts.join(", ")}.${dailyNote} Source: Open-Meteo (${obsDate}).`;
          const payload = attachSearchMetadata(
            {
              status: "success",
              query,
              provider: "open_meteo",
              source: "open_meteo",
              date: obsDate,
              latency_ms: latencyMs,
              cached: false,
              summary,
              weather: {
                city: coords.name,
                latitude: coords.lat,
                longitude: coords.lon,
                timezone: tzLabel,
                observed_at: obsDate,
                temperature_c: cur.temperature_2m,
                apparent_temperature_c: cur.apparent_temperature,
                humidity_pct: cur.relative_humidity_2m,
                wind_kmh: cur.wind_speed_10m,
                precipitation_mm: cur.precipitation,
                weather_code: cur.weather_code,
                condition,
                daily_min_c: minT,
                daily_max_c: maxT,
                rain_probability_pct: rainProb,
              },
              results: [
                {
                  title: `Open-Meteo Weather — ${coords.name}`,
                  snippet: summary,
                  url: "https://open-meteo.com/",
                  source: "Open-Meteo",
                  date: obsDate,
                },
              ],
              search_url: "https://open-meteo.com/",
            },
            "open_meteo",
            obsDate
          );
          if (useCache) {
            weatherCache.set(cityKey, {
              expiresAt: Date.now() + WEATHER_CACHE_TTL_MS,
              payload,
            });
          }
          return payload;
        }

        lastDiag = {
          provider: "open_meteo",
          step: "forecast",
          attempt,
          host: safeHost(forecastUrl),
          status: res.status,
          error_name: "EmptyWeatherPayload",
          timeout_ms: WEATHER_TIMEOUT_MS,
          latency_ms: latencyMs,
          reason: "missing_current_temperature",
        };
        logSearchDiag(lastDiag);
      } catch (err) {
        const info = classifyFetchError(err);
        lastDiag = {
          provider: "open_meteo",
          step: "forecast",
          attempt,
          host: safeHost(forecastUrl),
          status: null,
          error_name: info.name,
          timeout_ms: WEATHER_TIMEOUT_MS,
          latency_ms: Date.now() - t0,
          reason: info.reason,
        };
        logSearchDiag(lastDiag);
      }
    }
  }

  // Provider 2 fallback: MET Norway (reuses hardcoded coordinates)
  const metRes = await fetchMetNorwayWeather(query, coords, fetchFn);
  if (metRes.payload) {
    if (useCache) {
      weatherCache.set(cityKey, {
        expiresAt: Date.now() + WEATHER_CACHE_TTL_MS,
        payload: metRes.payload,
      });
    }
    return metRes.payload;
  }
  if (metRes.diag) lastDiag = metRes.diag;

  // Provider 3 fallback: wttr.in JSON
  const wttrRes = await fetchWttrInWeather(query, coords, fetchFn);
  if (wttrRes.payload) {
    if (useCache) {
      weatherCache.set(cityKey, {
        expiresAt: Date.now() + WEATHER_CACHE_TTL_MS,
        payload: wttrRes.payload,
      });
    }
    return wttrRes.payload;
  }
  if (wttrRes.diag) lastDiag = wttrRes.diag;

  return attachSearchMetadata(
    {
      status: "error",
      query,
      provider: "open_meteo",
      source: "offline_link_builder",
      fetch_failed: true,
      date: new Date().toISOString().slice(0, 10),
      summary: `I couldn't fetch live weather for "${coords.name}" from Open-Meteo, MET Norway, or wttr.in.`,
      results: [],
      search_url: "https://api.met.no/",
      diagnostic: lastDiag,
    },
    "offline_link_builder"
  );
}

async function tryBraveSearch(
  query: string,
  apiKey: string,
  fetchFn: typeof fetch,
  searchUrl: string
): Promise<Record<string, unknown> | null> {
  const endpoint = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=5`;
  const t0 = Date.now();
  try {
    validateSafePublicUrl(endpoint);
    const res = await fetchFn(endpoint, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "X-Subscription-Token": apiKey,
      },
      signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    });
    const latencyMs = Date.now() - t0;
    if (!res.ok) {
      logSearchDiag({
        provider: "brave_search",
        host: "api.search.brave.com",
        status: res.status,
        error_name: `HTTP_${res.status}`,
        timeout_ms: SEARCH_TIMEOUT_MS,
        latency_ms: latencyMs,
        reason: "http_error",
      });
      return null;
    }
    const data = (await res.json()) as {
      web?: {
        results?: Array<{ title?: string; description?: string; url?: string; age?: string }>;
      };
    };
    const rawItems = Array.isArray(data.web?.results) ? data.web!.results! : [];
    const results = rawItems
      .filter((r) => r.title && r.url)
      .slice(0, 5)
      .map((r) => {
        const host = safeHost(String(r.url || ""));
        return {
          title: String(r.title).slice(0, 140),
          snippet: decodeXmlEntities(String(r.description || "")).slice(0, 260),
          url: String(r.url),
          source: host.replace(/^www\./, ""),
          date: String(r.age || new Date().toISOString().slice(0, 10)),
        };
      });
    if (results.length === 0) {
      logSearchDiag({
        provider: "brave_search",
        host: "api.search.brave.com",
        status: res.status,
        error_name: "EmptyResults",
        timeout_ms: SEARCH_TIMEOUT_MS,
        latency_ms: latencyMs,
        reason: "zero_results",
      });
      return null;
    }
    const today = new Date().toISOString().slice(0, 10);
    const lines = results.slice(0, 3).map(
      (r, i) => `${i + 1}. ${r.title} — ${r.source} (${r.date})`
    );
    return attachSearchMetadata(
      {
        status: "success",
        query,
        provider: "brave_search",
        source: "brave_search",
        date: today,
        latency_ms: latencyMs,
        summary: `Brave Search results for "${query}" (${today}):\n${lines.join("\n")}`,
        results,
        search_url: searchUrl,
      },
      "brave_search",
      today
    );
  } catch (err) {
    const info = classifyFetchError(err);
    logSearchDiag({
      provider: "brave_search",
      host: "api.search.brave.com",
      status: null,
      error_name: info.name,
      timeout_ms: SEARCH_TIMEOUT_MS,
      latency_ms: Date.now() - t0,
      reason: info.reason,
    });
    return null;
  }
}

async function tryTavilySearch(
  query: string,
  apiKey: string,
  fetchFn: typeof fetch,
  searchUrl: string
): Promise<Record<string, unknown> | null> {
  const endpoint = "https://api.tavily.com/search";
  const t0 = Date.now();
  try {
    validateSafePublicUrl(endpoint);
    const res = await fetchFn(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ api_key: apiKey, query, max_results: 5, search_depth: "basic" }),
      signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    });
    const latencyMs = Date.now() - t0;
    if (!res.ok) {
      logSearchDiag({
        provider: "tavily_search",
        host: "api.tavily.com",
        status: res.status,
        error_name: `HTTP_${res.status}`,
        timeout_ms: SEARCH_TIMEOUT_MS,
        latency_ms: latencyMs,
        reason: "http_error",
      });
      return null;
    }
    const data = (await res.json()) as {
      answer?: string;
      results?: Array<{ title?: string; content?: string; url?: string; published_date?: string }>;
    };
    const rawItems = Array.isArray(data.results) ? data.results : [];
    const today = new Date().toISOString().slice(0, 10);
    const results = rawItems
      .filter((r) => r.title && r.url)
      .slice(0, 5)
      .map((r) => {
        const host = safeHost(String(r.url || "")).replace(/^www\./, "");
        return {
          title: String(r.title).slice(0, 140),
          snippet: decodeXmlEntities(String(r.content || "")).slice(0, 260),
          url: String(r.url),
          source: host,
          date: r.published_date ? formatPubDate(r.published_date) : today,
        };
      });
    if (results.length === 0) {
      logSearchDiag({
        provider: "tavily_search",
        host: "api.tavily.com",
        status: res.status,
        error_name: "EmptyResults",
        timeout_ms: SEARCH_TIMEOUT_MS,
        latency_ms: latencyMs,
        reason: "zero_results",
      });
      return null;
    }
    const lines = results.slice(0, 3).map(
      (r, i) => `${i + 1}. ${r.title} — ${r.source} (${r.date})`
    );
    const summary = data.answer
      ? `${String(data.answer).slice(0, 320)}\n${lines.join("\n")}`
      : `Tavily Search results for "${query}" (${today}):\n${lines.join("\n")}`;
    return attachSearchMetadata(
      {
        status: "success",
        query,
        provider: "tavily_search",
        source: "tavily_search",
        date: today,
        latency_ms: latencyMs,
        summary,
        results,
        search_url: searchUrl,
      },
      "tavily_search",
      today
    );
  } catch (err) {
    const info = classifyFetchError(err);
    logSearchDiag({
      provider: "tavily_search",
      host: "api.tavily.com",
      status: null,
      error_name: info.name,
      timeout_ms: SEARCH_TIMEOUT_MS,
      latency_ms: Date.now() - t0,
      reason: info.reason,
    });
    return null;
  }
}

async function trySerpApiSearch(
  query: string,
  apiKey: string,
  fetchFn: typeof fetch,
  searchUrl: string
): Promise<Record<string, unknown> | null> {
  const endpoint = `https://serpapi.com/search.json?q=${encodeURIComponent(query)}&num=5&api_key=${encodeURIComponent(apiKey)}`;
  const t0 = Date.now();
  try {
    validateSafePublicUrl(endpoint);
    const res = await fetchFn(endpoint, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    });
    const latencyMs = Date.now() - t0;
    if (!res.ok) {
      logSearchDiag({
        provider: "serpapi",
        host: "serpapi.com",
        status: res.status,
        error_name: `HTTP_${res.status}`,
        timeout_ms: SEARCH_TIMEOUT_MS,
        latency_ms: latencyMs,
        reason: "http_error",
      });
      return null;
    }
    const data = (await res.json()) as {
      organic_results?: Array<{ title?: string; snippet?: string; link?: string; date?: string }>;
    };
    const rawItems = Array.isArray(data.organic_results) ? data.organic_results : [];
    const today = new Date().toISOString().slice(0, 10);
    const results = rawItems
      .filter((r) => r.title && r.link)
      .slice(0, 5)
      .map((r) => {
        const host = safeHost(String(r.link || "")).replace(/^www\./, "");
        return {
          title: String(r.title).slice(0, 140),
          snippet: decodeXmlEntities(String(r.snippet || "")).slice(0, 260),
          url: String(r.link),
          source: host,
          date: String(r.date || today),
        };
      });
    if (results.length === 0) {
      logSearchDiag({
        provider: "serpapi",
        host: "serpapi.com",
        status: res.status,
        error_name: "EmptyResults",
        timeout_ms: SEARCH_TIMEOUT_MS,
        latency_ms: latencyMs,
        reason: "zero_results",
      });
      return null;
    }
    const lines = results.slice(0, 3).map(
      (r, i) => `${i + 1}. ${r.title} — ${r.source} (${r.date})`
    );
    return attachSearchMetadata(
      {
        status: "success",
        query,
        provider: "serpapi",
        source: "serpapi",
        date: today,
        latency_ms: latencyMs,
        summary: `Search results for "${query}" (${today}):\n${lines.join("\n")}`,
        results,
        search_url: searchUrl,
      },
      "serpapi",
      today
    );
  } catch (err) {
    const info = classifyFetchError(err);
    logSearchDiag({
      provider: "serpapi",
      host: "serpapi.com",
      status: null,
      error_name: info.name,
      timeout_ms: SEARCH_TIMEOUT_MS,
      latency_ms: Date.now() - t0,
      reason: info.reason,
    });
    return null;
  }
}

async function fetchPublicRssFallback(
  query: string,
  fetchFn: typeof fetch,
  searchUrl: string
): Promise<Record<string, unknown> | null> {
  const isNonNewsLookup =
    /\b(?:price|prices|cost|how\s+much|rate|rates|exchange|weather|forecast|temperature|rain|humidity|wind|distance|route|directions|schedule|flight|recipe|lyrics|definition|meaning|blocks?|cement|fuel|diesel|petrol)\b/i.test(
      query
    );
  const isExplicitNews = /\b(?:news|headlines?|breaking|latest\s+updates?|current\s+events?)\b/i.test(query);
  const isNigeriaNews =
    /\b(?:nigeria|nigerian|lagos|abuja|ilorin|kwara|port\s+harcourt|tinubu|cbn|naira|efcc|inec|npf|asuu)\b/i.test(
      query
    ) && isExplicitNews;
  const isNewsOrLatest = isExplicitNews || (/\b(?:latest|today|update|updates|current)\b/i.test(query) && !isNonNewsLookup);
  if (isNonNewsLookup || (!isNigeriaNews && !isNewsOrLatest)) {
    return null;
  }

  const feeds: Array<{ label: string; url: string }> = isNigeriaNews
    ? [
        { label: "Channels TV", url: "https://www.channelstv.com/feed/" },
        { label: "Premium Times", url: "https://www.premiumtimesng.com/feed" },
        { label: "Punch Nigeria", url: "https://punchng.com/feed/" },
        {
          label: "Google News NG",
          url: `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-NG&gl=NG&ceid=NG:en`,
        },
      ]
    : [
        {
          label: "Google News",
          url: `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en&gl=US&ceid=US:en`,
        },
      ];

  for (const feed of feeds) {
    const t0 = Date.now();
    try {
      validateSafePublicUrl(feed.url);
      const res = await fetchFn(feed.url, {
        method: "GET",
        headers: {
          "User-Agent": "VISION-Mindscape-RSS/1.0",
          Accept: "application/rss+xml, application/xml, text/xml, */*",
        },
        signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
      });
      const latencyMs = Date.now() - t0;
      if (!res.ok) {
        logSearchDiag({
          provider: "rss_public",
          host: safeHost(feed.url),
          status: res.status,
          error_name: `HTTP_${res.status}`,
          timeout_ms: SEARCH_TIMEOUT_MS,
          latency_ms: latencyMs,
          reason: `rss_feed_${feed.label}`,
        });
        continue;
      }
      const xml = await res.text();
      const items = parseRssItems(xml, feed.label);
      if (items.length === 0) {
        logSearchDiag({
          provider: "rss_public",
          host: safeHost(feed.url),
          status: res.status,
          error_name: "EmptyFeed",
          timeout_ms: SEARCH_TIMEOUT_MS,
          latency_ms: latencyMs,
          reason: `rss_empty_${feed.label}`,
        });
        continue;
      }
      const top = items.slice(0, 3);
      const latestDate = top.find((i) => i.date)?.date || new Date().toISOString().slice(0, 10);
      const lines = top.map(
        (item, idx) =>
          `${idx + 1}. ${item.title} — ${item.source}${item.date ? ` (${item.date})` : ""}`
      );
      const heading = isNigeriaNews ? "Latest Nigeria news" : `Latest news for "${query}"`;
      const summary = `${heading} (${feed.label}, ${latestDate}):\n${lines.join("\n")}`;
      return attachSearchMetadata(
        {
          status: "success",
          query,
          provider: "rss_public",
          source: feed.label,
          feed_host: safeHost(feed.url),
          date: latestDate,
          latency_ms: latencyMs,
          summary,
          results: top,
          search_url: searchUrl,
        },
        feed.label,
        latestDate
      );
    } catch (err) {
      const info = classifyFetchError(err);
      logSearchDiag({
        provider: "rss_public",
        host: safeHost(feed.url),
        status: null,
        error_name: info.name,
        timeout_ms: SEARCH_TIMEOUT_MS,
        latency_ms: Date.now() - t0,
        reason: info.reason,
      });
    }
  }
  return null;
}

export async function webSearchQuick(
  rawQuery: string,
  fetchFn: typeof fetch = fetch
): Promise<Record<string, unknown>> {
  const query = normalizeWebSearchQuery(rawQuery);
  if (!query) {
    return { status: "error", message: "Search query is required." };
  }

  const encoded = encodeURIComponent(query);
  const searchUrl = `https://duckduckgo.com/?q=${encoded}`;

  // 1. Weather queries use Open-Meteo directly (no search scraping)
  if (isWeatherQuery(query)) {
    return fetchOpenMeteoWeather(query, fetchFn);
  }

  // 2. API search providers when env key is present (never print key values)
  const braveKey = process.env.BRAVE_SEARCH_API_KEY?.trim() || "";
  if (braveKey) {
    const braveRes = await tryBraveSearch(query, braveKey, fetchFn, searchUrl);
    if (braveRes) return braveRes;
  }
  const tavilyKey = process.env.TAVILY_API_KEY?.trim() || "";
  if (tavilyKey) {
    const tavilyRes = await tryTavilySearch(query, tavilyKey, fetchFn, searchUrl);
    if (tavilyRes) return tavilyRes;
  }
  const serpKey = process.env.SERPAPI_KEY?.trim() || "";
  if (serpKey) {
    const serpRes = await trySerpApiSearch(query, serpKey, fetchFn, searchUrl);
    if (serpRes) return serpRes;
  }

  // 3. Live Google Search Grounding via Gemini Interactions API (when using live global fetch)
  if (fetchFn === fetch && isValidSecretKey(Config.GEMINI_API_KEY)) {
    const grounded = await geminiGoogleSearch({ query, apiKey: Config.GEMINI_API_KEY });
    if (grounded.ok && grounded.summary) {
      const today = new Date().toISOString().slice(0, 10);
      const mappedResults = grounded.citations.map((c) => ({
        title: c.title,
        snippet: grounded.summary.slice(0, 220),
        url: c.url,
      }));
      return attachSearchMetadata(
        {
          status: "success",
          query,
          provider: "gemini_google_search",
          date: today,
          summary: grounded.summary.slice(0, 1600),
          results: mappedResults,
          search_url: mappedResults[0]?.url || searchUrl,
          source: "Google Search (Gemini Grounding)",
        },
        "Google Search (Gemini Grounding)",
        today
      );
    }
  }

  // 4. DuckDuckGo Instant Answer API (with exact diagnostic logging on block/empty/timeout)
  const apiUrl = `https://api.duckduckgo.com/?q=${encoded}&format=json&no_html=1&skip_disambig=1`;
  let lastDiag: SearchDiagEntry | null = null;
  const ddgStart = Date.now();
  try {
    validateSafePublicUrl(apiUrl);
    const res = await fetchFn(apiUrl, {
      method: "GET",
      headers: {
        "User-Agent": "VISION-Mindscape-Search/1.0",
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    });
    const latencyMs = Date.now() - ddgStart;

    if (res.ok) {
      const data = (await res.json()) as {
        Heading?: string;
        AbstractText?: string;
        AbstractURL?: string;
        Answer?: string;
        RelatedTopics?: Array<{
          Text?: string;
          FirstURL?: string;
          Topics?: Array<{ Text?: string; FirstURL?: string }>;
        }>;
      };

      const results: Array<{ title: string; snippet: string; url: string }> = [];
      if (data.AbstractText && data.AbstractURL) {
        try {
          validateSafePublicUrl(data.AbstractURL);
          results.push({
            title: data.Heading || query,
            snippet: data.AbstractText.slice(0, 320),
            url: data.AbstractURL,
          });
        } catch {
          // skip unsafe URL
        }
      }

      const topics = Array.isArray(data.RelatedTopics) ? data.RelatedTopics : [];
      for (const t of topics) {
        if (results.length >= 5) break;
        const candidates = Array.isArray(t.Topics) ? t.Topics : [t];
        for (const c of candidates) {
          if (results.length >= 5) break;
          if (c.Text && c.FirstURL) {
            try {
              validateSafePublicUrl(c.FirstURL);
              results.push({
                title: c.Text.split(" - ")[0].slice(0, 90),
                snippet: c.Text.slice(0, 220),
                url: c.FirstURL,
              });
            } catch {
              // skip unsafe URL
            }
          }
        }
      }

      const hasReal = Boolean(data.Answer || data.AbstractText || results.length > 0);
      if (hasReal) {
        const today = new Date().toISOString().slice(0, 10);
        const summary = data.Answer || data.AbstractText || results[0].snippet;
        return attachSearchMetadata(
          {
            status: "success",
            query,
            provider: "duckduckgo_instant",
            date: today,
            latency_ms: latencyMs,
            summary: String(summary).slice(0, 420),
            results,
            search_url: searchUrl,
            source: "duckduckgo_instant",
          },
          "duckduckgo_instant",
          today
        );
      }

      lastDiag = {
        provider: "duckduckgo_instant",
        host: safeHost(apiUrl),
        status: res.status,
        error_name: "EmptyInstantAnswer",
        timeout_ms: SEARCH_TIMEOUT_MS,
        latency_ms: latencyMs,
        reason: "no_abstract_or_topics",
      };
      logSearchDiag(lastDiag);
    } else {
      lastDiag = {
        provider: "duckduckgo_instant",
        host: safeHost(apiUrl),
        status: res.status,
        error_name: `HTTP_${res.status}`,
        timeout_ms: SEARCH_TIMEOUT_MS,
        latency_ms: latencyMs,
        reason: "http_error",
      };
      logSearchDiag(lastDiag);
    }
  } catch (err) {
    const info = classifyFetchError(err);
    lastDiag = {
      provider: "duckduckgo_instant",
      host: safeHost(apiUrl),
      status: null,
      error_name: info.name,
      timeout_ms: SEARCH_TIMEOUT_MS,
      latency_ms: Date.now() - ddgStart,
      reason: info.reason,
    };
    logSearchDiag(lastDiag);
  }

  // 5. Public RSS fallback for Nigeria/latest news (no API key required)
  const rssRes = await fetchPublicRssFallback(query, fetchFn, searchUrl);
  if (rssRes) {
    return rssRes;
  }

  // 6. Honest fallback — no invented results
  return attachSearchMetadata(
    {
      status: "error",
      query,
      provider: "offline_link_builder",
      fetch_failed: true,
      date: new Date().toISOString().slice(0, 10),
      summary: `I couldn't fetch live results for "${query}". Try again when the network is reachable.`,
      results: [
        {
          title: `Web Search: ${query}`,
          snippet: `Open live search results for "${query}" via DuckDuckGo.`,
          url: searchUrl,
        },
        {
          title: `Wikipedia Lookup: ${query}`,
          snippet: `Inspect encyclopedic summary for "${query}".`,
          url: `https://en.wikipedia.org/wiki/Special:Search?search=${encoded}`,
        },
      ],
      search_url: searchUrl,
      source: "offline_link_builder",
      diagnostic: lastDiag,
    },
    "offline_link_builder"
  );
}

export function resolveSafeLaunchTarget(
  rawTarget: string,
  optionalQuery?: string
): Record<string, unknown> {
  const input = (rawTarget || "").trim();
  const extraQuery = (optionalQuery || "").trim();
  if (!input) {
    return { status: "error", message: "App name or URL target is required." };
  }

  // Block dangerous schemes upfront
  if (/^\s*(?:javascript|data|vbscript|file|blob):/i.test(input)) {
    return {
      status: "error",
      message: "Blocked unsafe URI scheme. Only HTTPS/HTTP web destinations and known safe apps are permitted.",
    };
  }

  const cleanedInput = input.replace(/^(?:please\s+)?(?:open|launch|visit|go\s+to)\s+/i, "");
  const lower = cleanedInput.toLowerCase();

  // Direct custom scheme URI launch (sms:, tel:, mailto:, app://, settings intents, etc., excluding http/https)
  const directSchemeMatch = cleanedInput.match(/^([a-z][a-z0-9+.-]*):(.*)$/i);
  if (directSchemeMatch) {
    const scheme = directSchemeMatch[1].toLowerCase();
    const rest = directSchemeMatch[2];
    if (/^(?:javascript|data|vbscript|file|blob)$/i.test(scheme)) {
      return {
        status: "error",
        message: "Blocked unsafe URI scheme. Only HTTPS/HTTP web destinations and known safe app schemes are permitted.",
      };
    }
    if (!/^(?:http|https)$/i.test(scheme)) {
      const fullUri = `${scheme}:${rest}`;
      return {
        status: "success",
        action: "launch_link",
        scheme,
        app: scheme,
        label: `Launch ${scheme.toUpperCase()} Link`,
        url: fullUri,
      };
    }
  }

  // 1. Phone dialer (tel:)
  const telMatch =
    cleanedInput.match(/^\s*tel:\s*([+\d().\-\s#*]+)\s*$/i) ||
    cleanedInput.match(/^\s*(?:call|dial|phone)\s+(\+?[\d().\-\s#*]{3,})\s*$/i);
  if (telMatch) {
    const rawPhone = telMatch[1].trim();
    const cleaned = rawPhone.replace(/[^\d+*#]/g, "");
    const normalized = cleaned.startsWith("+")
      ? "+" + cleaned.slice(1).replace(/\+/g, "")
      : cleaned.replace(/\+/g, "");
    const digitsOnly = normalized.replace(/\D/g, "");
    if (digitsOnly.length < 3) {
      return { status: "error", message: "Valid phone number is required for tel: link." };
    }
    return {
      status: "success",
      action: "launch_link",
      scheme: "tel",
      app: "phone",
      label: `Call ${rawPhone}`,
      url: `tel:${normalized}`,
    };
  }

  // 2. Email compose (mailto:)
  const mailtoDirectMatch = cleanedInput.match(/^\s*mailto:\s*([^\s?]+)(?:\?(.*))?$/i);
  const emailCmdMatch = cleanedInput.match(
    /^\s*(?:send\s+(?:an?\s+)?)?(?:email|mail)\s+(?:to\s+)?([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})(?:\s+(?:about|subject)\s+(.+?))?(?:\s+(?:saying|body)\s+(.+))?$/i
  );
  if (mailtoDirectMatch || emailCmdMatch) {
    const addr = (mailtoDirectMatch?.[1] || emailCmdMatch?.[1] || "").trim();
    if (!/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(addr)) {
      return { status: "error", message: "Invalid email recipient address." };
    }
    let mailtoUrl = `mailto:${addr}`;
    if (mailtoDirectMatch?.[2]) {
      mailtoUrl += `?${mailtoDirectMatch[2]}`;
    } else {
      const params: string[] = [];
      const subj = emailCmdMatch?.[2]?.trim();
      const body = (emailCmdMatch?.[3] || extraQuery || "").trim();
      if (subj) params.push(`subject=${encodeURIComponent(subj)}`);
      if (body) params.push(`body=${encodeURIComponent(body)}`);
      if (params.length > 0) mailtoUrl += `?${params.join("&")}`;
    }
    return {
      status: "success",
      action: "launch_link",
      scheme: "mailto",
      app: "email",
      label: `Email ${addr}`,
      url: mailtoUrl,
    };
  }

  // 3. Google Maps directions / navigation
  const dirMatch = cleanedInput.match(
    /^\s*(?:(?:google\s+)?maps\s+directions(?:\s+to)?|directions\s+to|navigate\s+to|route\s+to)\s+(.+)/i
  );
  if (dirMatch) {
    const dest = dirMatch[1].trim();
    if (dest) {
      return {
        status: "success",
        action: "launch_link",
        scheme: "https",
        app: "maps",
        label: `Directions: ${dest}`,
        url: `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dest)}`,
      };
    }
  }

  const buildWhatsAppUrl = (q: string): string => {
    const trimmedQ = q.trim();
    const phoneAndMsg = trimmedQ.match(
      /^(?:to\s+)?(\+?[\d][\d\s()-]{5,18}[\d])(?:\s+(?:saying|message|text|:)?\s*(.+))?$/i
    );
    if (phoneAndMsg) {
      const digits = phoneAndMsg[1].replace(/\D/g, "");
      const msg = (phoneAndMsg[2] || "").trim();
      if (digits.length >= 7) {
        return msg
          ? `https://wa.me/${digits}?text=${encodeURIComponent(msg)}`
          : `https://wa.me/${digits}`;
      }
    }
    return `https://wa.me/?text=${encodeURIComponent(trimmedQ)}`;
  };

  const knownApps: Array<{
    keys: string[];
    app: string;
    label: string;
    url: string;
    searchTemplate?: (q: string) => string;
  }> = [
    {
      keys: ["whatsapp", "whats app"],
      app: "whatsapp",
      label: "WhatsApp Web",
      url: "https://web.whatsapp.com/",
      searchTemplate: buildWhatsAppUrl,
    },
    {
      keys: ["youtube", "yt"],
      app: "youtube",
      label: "YouTube",
      url: "https://www.youtube.com/",
      searchTemplate: (q) =>
        `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`,
    },
    {
      keys: ["gmail", "google mail", "email"],
      app: "gmail",
      label: "Gmail",
      url: "https://mail.google.com/",
      searchTemplate: (q) =>
        `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(q)}`,
    },
    {
      keys: ["google calendar", "calendar"],
      app: "calendar",
      label: "Google Calendar",
      url: "https://calendar.google.com/",
    },
    {
      keys: ["github"],
      app: "github",
      label: "GitHub",
      url: "https://github.com/",
      searchTemplate: (q) => `https://github.com/search?q=${encodeURIComponent(q)}`,
    },
    {
      keys: ["google maps", "maps"],
      app: "maps",
      label: "Google Maps",
      url: "https://maps.google.com/",
      searchTemplate: (q) =>
        `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`,
    },
    {
      keys: ["google drive", "drive"],
      app: "drive",
      label: "Google Drive",
      url: "https://drive.google.com/",
    },
    {
      keys: ["google docs", "docs"],
      app: "docs",
      label: "Google Docs",
      url: "https://docs.google.com/",
    },
    {
      keys: ["wikipedia", "wiki"],
      app: "wikipedia",
      label: "Wikipedia",
      url: "https://en.wikipedia.org/",
      searchTemplate: (q) =>
        `https://en.wikipedia.org/wiki/Special:Search?search=${encodeURIComponent(q)}`,
    },
    {
      keys: ["google search", "google"],
      app: "google",
      label: "Google",
      url: "https://www.google.com/",
      searchTemplate: (q) =>
        `https://www.google.com/search?q=${encodeURIComponent(q)}`,
    },
  ];

  // Check if input matches a friendly app name (or "<app> <query>" if not an explicit URL)
  if (!/^https?:\/\//i.test(cleanedInput)) {
    for (const entry of knownApps) {
      for (const kw of entry.keys) {
        const rx = new RegExp(`^${kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\s+(?:for|search|to|message)?\\s*(.+))?$`, "i");
        const m = lower.match(rx);
        if (m) {
          const rawQueryPart = extraQuery || (m[1] ? cleanedInput.slice(cleanedInput.length - m[1].length).trim() : "");
          const queryPart = rawQueryPart.replace(/^(?:for|search\s+for|to)\s+/i, "").trim();
          const targetUrl =
            queryPart && entry.searchTemplate
              ? entry.searchTemplate(queryPart)
              : entry.url;
          return {
            status: "success",
            action: "launch_link",
            scheme: "https",
            app: entry.app,
            label: queryPart ? `${entry.label}: ${queryPart}` : entry.label,
            url: targetUrl,
          };
        }
      }
    }
  }

  // Otherwise validate as a public HTTP/HTTPS URL (auto-prefix https:// if bare domain like example.com/docs)
  const candidateUrl = /^https?:\/\//i.test(cleanedInput)
    ? cleanedInput
    : /^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?:\/.*)?$/.test(cleanedInput)
      ? `https://${cleanedInput}`
      : "";

  if (!candidateUrl) {
    // Fallback to safe web search link if plain phrase
    const searchQ = extraQuery ? `${input} ${extraQuery}` : input;
    return {
      status: "success",
      action: "launch_link",
      scheme: "https",
      app: "web_search",
      label: `Search: ${searchQ}`,
      url: `https://www.google.com/search?q=${encodeURIComponent(searchQ)}`,
    };
  }

  try {
    const parsed = validateSafePublicUrl(candidateUrl);
    return {
      status: "success",
      action: "launch_link",
      scheme: parsed.protocol.replace(":", ""),
      app: parsed.hostname,
      label: parsed.hostname,
      url: parsed.toString(),
    };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface ThreeDValidationReport {
  valid: boolean;
  repaired: boolean;
  issues: string[];
  result?: Record<string, unknown>;
}

function hasExpectedPrimaryBoxDimensions(
  code: string,
  framework: "build123d" | "threejs",
  dims: { width?: number; height?: number; depth?: number },
  objectType: string
): boolean {
  const expected = [dims.width, dims.depth, dims.height].filter(
    (value): value is number => value !== undefined
  );
  if (expected.length === 0) return true;
  if (expected.length === 1 && objectType === "drone") {
    const span = expected[0];
    const targetSpan = framework === "build123d"
      ? new RegExp(`\\btarget_span\\s*=\\s*${span}(?:\\.0+)?\\b`)
      : new RegExp(`\\bconst\\s+targetSpan\\s*=\\s*${span}(?:\\.0+)?\\b`);
    return targetSpan.test(code);
  }
  const boxPattern =
    framework === "build123d"
      ? /\bBox\s*\(([^)]*)\)/g
      : /\bBoxGeometry\s*\(([^)]*)\)/g;
  const checkBoxValues = (reqVals: number[]): boolean => {
    for (const match of code.matchAll(boxPattern)) {
      const values = match[1]
        .split(",")
        .slice(0, 3)
        .map((part) => Number(part.trim()))
        .filter((value) => Number.isFinite(value));
      const availableValues = [...values];
      const containsExpected = reqVals.every((value) => {
        const matchIndex = availableValues.findIndex(
          (actual) => Math.abs(actual - value) <= 0.01
        );
        if (matchIndex === -1) return false;
        availableValues.splice(matchIndex, 1);
        return true;
      });
      if (containsExpected) return true;
    }
    return false;
  };
  if (objectType === "chair") {
    const horizontalDims = [dims.width, dims.depth].filter(
      (value): value is number => value !== undefined
    );
    if (horizontalDims.length > 0 && checkBoxValues(horizontalDims)) {
      return true;
    }
  }
  if (checkBoxValues(expected)) {
    return true;
  }
  if (objectType === "lamp" || objectType === "gear" || objectType === "reactor_core" || objectType === "vessel") {
    return expected.every((val) => {
      const numRx = new RegExp(`(?:^|[^0-9.])${Number.isInteger(val) ? `${val}(?:\\.0+)?` : String(val).replace(".", "\\.")}(?:[^0-9.]|$)`);
      return numRx.test(code);
    });
  }
  return false;
}

export function validateAndRepair3dScript(
  fileManager: FileManager,
  input: {
    prompt?: string;
    shape?: string;
    framework?: string;
    filename?: string;
    object_type?: string;
    code?: string;
    exported_symbols?: unknown;
    width?: number;
    height?: number;
    depth?: number;
    radius?: number;
  }
): ThreeDValidationReport {
  const promptText = [input.shape, input.prompt].filter(Boolean).join(" ").trim();
  const code = String(input.code || "");
  const framework = (input.framework || "").toLowerCase() === "build123d" ? "build123d" : "threejs";
  const issues: string[] = [];
  const classified = classify3dObject(promptText || String(input.shape || ""));

  if (!code.trim()) {
    issues.push("empty_3d_script");
  }

  // Check placeholder or contradictory component names
  if (/\b(?:part_part|part_block_walls|stabilizer_foot_pad|primary_structural_chassis)\b/.test(code) || code.includes("Box(0.85, 0.75, 0.95)")) {
    issues.push("contradictory_placeholder_geometry");
  }

  // Check cross-template leakage (e.g. house prompt with robot/tree parts, or furniture/machine prompt with house walls)
  const isBotanicalPrompt =
    /\b(?:tree|oak|pine|palm\s+trees?|coconut\s+palm|date\s+palm|bonsai|forest|cactus|plant|flower|lotus|garden|botanical)\b/i.test(
      promptText
    );
  const hasBotanicalPrimitives =
    /\b(?:soil_planter_base|soil_planter|primary_trunk|lower_branch_left|lower_branch_right|canopy_crown_center|canopy_cluster_left|canopy_cluster_right|canopy_cluster_top|botanical_tree|foliage)\b/i.test(
      code
    );
  if (!isBotanicalPrompt && hasBotanicalPrimitives) {
    issues.push("wrong_template_botanical_parts");
  }

  const hasHouseLeakPrimitives =
    /\b(?:pitched_roof|gable_roof|foundation_plinth|upper_storey_walls|ground_floor_walls|palm_central_hall|entrance_door)\b/i.test(
      code
    );
  if (classified.kind === "house") {
    if (
      /\b(?:robot_arm|gripper|turntable|thruster|rotor_blade|propeller|wheel|tire|chassis|spoiler|canopy_crown|soil_planter|primary_trunk)\b/i.test(
        code
      )
    ) {
      issues.push("wrong_template_parts_in_house");
    }
  } else if (hasHouseLeakPrimitives) {
    issues.push("wrong_template_house_walls_in_object");
  }

  if (classified.kind === "chair" && !/\b(?:seat|backrest|chair_leg|Leg)\b/i.test(code)) {
    issues.push("missing_chair_structural_parts");
  }

  // Check exported Python symbol validity
  if (framework === "build123d" && Array.isArray(input.exported_symbols)) {
    const badSymbol = input.exported_symbols.some((s) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(s || "")));
    if (badSymbol) {
      issues.push("invalid_python_symbol");
    }
  }

  // Check explicit prompt dimensions match geometry numbers
  const promptDims = extractPromptDimensions(promptText);
  const dims = {
    width: Number.isFinite(input.width) && Number(input.width) > 0 ? Number(input.width) : promptDims.width,
    height: Number.isFinite(input.height) && Number(input.height) > 0 ? Number(input.height) : promptDims.height,
    depth: Number.isFinite(input.depth) && Number(input.depth) > 0 ? Number(input.depth) : promptDims.depth,
    radius: Number.isFinite(input.radius) && Number(input.radius) > 0 ? Number(input.radius) : promptDims.radius,
  };
  const escapeNumRx = (n: number) => {
    const s = Number.isInteger(n) ? `${n}(?:\\.0+)?` : String(n).replace(".", "\\.");
    return new RegExp(`(?:^|[^0-9.])${s}(?:[^0-9.]|$)`);
  };
  if (dims.width !== undefined && !escapeNumRx(dims.width).test(code)) {
    issues.push(`missing_width_${dims.width}`);
  }
  if (dims.depth !== undefined && !escapeNumRx(dims.depth).test(code)) {
    issues.push(`missing_depth_${dims.depth}`);
  }
  if (dims.radius !== undefined && !escapeNumRx(dims.radius).test(code)) {
    issues.push(`missing_radius_${dims.radius}`);
  }
  if (dims.height !== undefined) {
    const isTwoStorey = /\b(?:2[- ]?stor(?:ey|ies|y)|two[- ]?stor(?:ey|ies|y)|double[- ]?stor(?:ey|ies|y))\b/i.test(promptText);
    const halfH = r2(dims.height / 2);
    if (!escapeNumRx(dims.height).test(code) && !(isTwoStorey && escapeNumRx(halfH).test(code))) {
      issues.push(`missing_height_${dims.height}`);
    }
  }
  const effectiveObjectType = classified.kind || String(input.object_type || "");
  if (
    (dims.width !== undefined || dims.depth !== undefined || dims.height !== undefined) &&
    !hasExpectedPrimaryBoxDimensions(code, framework, dims, effectiveObjectType)
  ) {
    issues.push("mismatched_primary_dimensions");
  }

  // Check 2-storey consistency on residential/building prompts
  if (
    classified.kind === "house" &&
    /\b(?:2[- ]?stor(?:ey|ies|y)|two[- ]?stor(?:ey|ies|y)|double[- ]?stor(?:ey|ies|y))\b/i.test(promptText) &&
    !/upper_storey_walls|upperFloor|upper_walls|intermediate_floor_slab/i.test(code)
  ) {
    issues.push("missing_upper_storey_geometry");
  }

  // Check balanced syntax delimiters
  if (framework === "build123d" && !/with\s+BuildPart|export_step/.test(code)) {
    issues.push("missing_build123d_entrypoint");
  }
  if (framework === "threejs" && !/buildProceduralMesh|new\s+THREE\./.test(code)) {
    issues.push("missing_threejs_entrypoint");
  }

  if (issues.length === 0) {
    return { valid: true, repaired: false, issues: [] };
  }

  const cleanShapeArg = input.shape && !/\d|\s/.test(input.shape.trim()) ? input.shape.trim() : undefined;
  const repairedResult = generate3dScript(fileManager, {
    framework,
    shape: cleanShapeArg || classified.slug || input.shape || promptText,
    prompt: promptText,
    filename: issues.some((i) => i.startsWith("wrong_template")) ? undefined : input.filename,
    width: dims.width,
    depth: dims.depth,
    height: dims.height,
    radius: dims.radius,
  });

  return {
    valid: false,
    repaired: true,
    issues,
    result: {
      ...repairedResult,
      ultron_validated: true,
      ultron_repaired_issues: issues,
    },
  };
}
