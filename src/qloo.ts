import { Config } from "./config.js";
import { safeExceptionMessage } from "./security.js";
import { MemoryStore } from "./stores.js";

export const ALLOWED_CATEGORIES: Record<string, string> = {
  artist: "urn:entity:artist",
  movie: "urn:entity:movie",
  tv_show: "urn:entity:tv_show",
  book: "urn:entity:book",
  brand: "urn:entity:brand",
  destination: "urn:entity:destination",
  person: "urn:entity:person",
  place: "urn:entity:place",
  podcast: "urn:entity:podcast",
  videogame: "urn:entity:videogame",
};

export function normalizeCategory(cat: string): string {
  if (!cat) return "movie";
  let c = String(cat).trim().toLowerCase();
  if (c.startsWith("urn:entity:")) {
    c = c.slice("urn:entity:".length);
  } else if (c.startsWith("urn:")) {
    const parts = c.split(":");
    c = parts[parts.length - 1] || "movie";
  }
  c = c.replace(/[-\s]+/g, "_");
  if (ALLOWED_CATEGORIES[c]) return c;

  const aliases: Record<string, string> = {
    movies: "movie",
    film: "movie",
    films: "movie",
    artists: "artist",
    musician: "artist",
    musicians: "artist",
    band: "artist",
    bands: "artist",
    tv: "tv_show",
    tv_shows: "tv_show",
    tvshow: "tv_show",
    tvshows: "tv_show",
    shows: "tv_show",
    show: "tv_show",
    books: "book",
    brands: "brand",
    destinations: "destination",
    persons: "person",
    people: "person",
    places: "place",
    podcasts: "podcast",
    videogames: "videogame",
    video_game: "videogame",
    video_games: "videogame",
    game: "videogame",
    games: "videogame",
  };
  return aliases[c] ?? "movie";
}

function normalizeEntityType(rawType: string): string {
  if (!rawType) return "Entity";
  let t = rawType.trim();
  if (t.startsWith("urn:entity:")) {
    t = t.slice("urn:entity:".length);
  } else if (t.startsWith("urn:")) {
    const parts = t.split(":");
    t = parts[parts.length - 1] || "";
  }
  if (!t) return "Entity";
  const abbreviations: Record<string, string> = {
    tv: "TV",
    dj: "DJ",
    ai: "AI",
  };
  return t
    .replace(/_/g, " ")
    .split(/\s+/)
    .map((w) => abbreviations[w.toLowerCase()] ?? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
}

function normalizeUrl(url: unknown): string {
  if (typeof url !== "string") return "";
  let u = url.trim();
  if (u.startsWith("http://")) {
    const lower = u.toLowerCase();
    const knownHttps = [
      "wikipedia.org",
      "imdb.com",
      "spotify.com",
      "instagram.com",
      "youtube.com",
      "twitter.com",
      "x.com",
      "facebook.com",
      "amazon.com",
      "apple.com",
      "soundcloud.com",
      "discogs.com",
      "wikidata.org",
      "qloo.com",
      "goodreads.com",
      "letterboxd.com",
    ];
    if (knownHttps.some((d) => lower.includes(d))) {
      u = "https://" + u.slice(7);
    }
  }
  return u;
}

export class QlooProvider {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(apiKey?: string, baseUrl?: string, timeoutMs = 20000) {
    this.apiKey = apiKey ?? Config.QLOO_API_KEY;
    this.baseUrl = (baseUrl || Config.QLOO_BASE_URL).replace(/\/+$/, "");
    this.timeoutMs = timeoutMs;
  }

  private async get(
    endpoint: string,
    params: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    if (
      !this.apiKey ||
      ["your_api_key_here", "your_qloo_api_key_here"].includes(
        this.apiKey.trim()
      )
    ) {
      throw new Error(
        "QLOO_API_KEY is missing. Configure it locally before making API calls."
      );
    }
    if (!this.baseUrl.startsWith("https://")) {
      throw new Error("QLOO_BASE_URL must use HTTPS.");
    }

    const searchParams = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null) continue;
      if (Array.isArray(v)) {
        for (const item of v) {
          searchParams.append(k, String(item));
        }
      } else {
        searchParams.append(k, String(v));
      }
    }

    const qs = searchParams.toString();
    const url = `${this.baseUrl}${endpoint}${qs ? `?${qs}` : ""}`;

    const res = await fetch(url, {
      method: "GET",
      headers: {
        "X-Api-Key": this.apiKey,
        Accept: "application/json",
        "User-Agent": "JARVIS-Cultural-Intelligence/1.0",
      },
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!res.ok) {
      if (res.status === 429) {
        throw new Error("Qloo API rate limit exceeded. Please try again later.");
      }
      if (res.status === 403) {
        throw new Error(
          "Qloo API access forbidden. Check your API key and account permissions."
        );
      }
      if (res.status === 404) {
        throw new Error("Qloo API endpoint or resource not found.");
      }
      throw new Error(
        `Qloo API returned HTTP ${res.status}. Check the endpoint, parameters, API key, and account access.`
      );
    }

    const payload = (await res.json()) as unknown;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new Error("Qloo returned an unexpected response format.");
    }
    return payload as Record<string, unknown>;
  }

  async search(
    query: string,
    params: Record<string, unknown> = {}
  ): Promise<Record<string, unknown>> {
    if (!query || !query.trim()) {
      throw new Error("Search query cannot be empty.");
    }
    return this.get("/v2/search", { query: query.trim(), ...params });
  }

  async insights(
    params: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    if (!params || Object.keys(params).length === 0) {
      throw new Error("Insights require valid Qloo API parameters.");
    }
    return this.get("/v2/insights", params);
  }

  async trending(
    category = "movie",
    params: Record<string, unknown> = {}
  ): Promise<Record<string, unknown>> {
    const normCat = normalizeCategory(category);
    const typeUrn =
      ALLOWED_CATEGORIES[normCat] ||
      ALLOWED_CATEGORIES[category] ||
      `urn:entity:${category}`;
    try {
      return await this.insights({
        "filter.type": typeUrn,
        "bias.trends": "high",
        ...params,
      });
    } catch {
      const take = params.take ?? 12;
      try {
        const res = await this.search(category, { types: typeUrn, take });
        if (res && (res.results || res.entities || res.items)) return res;
      } catch {
        // fallback
      }
      try {
        return await this.search("popular", { types: typeUrn, take });
      } catch {
        throw new Error("Qloo trending currently unavailable.");
      }
    }
  }

  async geographic(
    location: string,
    seedEntityId: string,
    targetType = "movie",
    params: Record<string, unknown> = {}
  ): Promise<Record<string, unknown>> {
    return this.insights({
      "filter.type": `urn:entity:${targetType}`,
      "signal.interests.entities": seedEntityId,
      "filter.location.query": location,
      ...params,
    });
  }

  async compare(
    entityIds: string[],
    targetType = "movie",
    params: Record<string, unknown> = {}
  ): Promise<Record<string, unknown>> {
    if (!entityIds || entityIds.length === 0) {
      throw new Error("Comparison requires at least one entity ID.");
    }
    return this.insights({
      "filter.type": `urn:entity:${targetType}`,
      "signal.interests.entities": entityIds,
      ...params,
    });
  }
}

export function serializeEntity(item: Record<string, unknown>): Record<string, unknown> {
  const props = ((item.properties as Record<string, unknown>) || {}) as Record<
    string,
    unknown
  >;

  let rawImg: unknown =
    props.image ||
    item.image ||
    props.images ||
    item.images ||
    props.thumbnail ||
    "";
  if (Array.isArray(rawImg) && rawImg.length > 0) {
    rawImg = rawImg[0];
  }
  let image = "";
  if (rawImg && typeof rawImg === "object") {
    const imgObj = rawImg as Record<string, unknown>;
    image = String(
      imgObj.url ||
        imgObj.source ||
        imgObj.large ||
        imgObj.medium ||
        imgObj.small ||
        ""
    );
  } else if (typeof rawImg === "string") {
    image = rawImg;
  }
  image = normalizeUrl(image);

  const rawType = String(item.type || item.entity_type || props.type || "");
  const normalizedType = normalizeEntityType(rawType);

  const rawTags = (item.tags || props.tags || []) as unknown[];
  const tags = Array.isArray(rawTags)
    ? rawTags.slice(0, 15).map((t) => {
        if (t && typeof t === "object") {
          const obj = t as Record<string, unknown>;
          return {
            id: String(obj.id || ""),
            name: String(obj.name || obj.title || ""),
            type: String(obj.type || "tag"),
          };
        }
        return { id: String(t), name: String(t), type: "tag" };
      })
    : [];

  const rawExt = (item.external || props.external || {}) as Record<
    string,
    unknown
  >;
  const external: Record<string, string> = {};
  if (rawExt && typeof rawExt === "object") {
    for (const [k, v] of Object.entries(rawExt)) {
      if (
        typeof v === "string" &&
        (v.startsWith("http://") || v.startsWith("https://"))
      ) {
        external[k] = normalizeUrl(v);
      } else if (v && typeof v === "object" && "url" in v) {
        external[k] = normalizeUrl(
          String((v as Record<string, unknown>).url || "")
        );
      }
    }
  }

  const websites = props.websites || item.websites || [];
  if (Array.isArray(websites)) {
    const valid = websites
      .filter(
        (w): w is string =>
          typeof w === "string" &&
          (w.startsWith("http://") || w.startsWith("https://"))
      )
      .map(normalizeUrl);
    if (valid.length > 0) external.website = valid[0];
  }

  return {
    entity_id: String(item.entity_id || item.id || ""),
    name: String(item.name || "Unnamed result").slice(0, 200),
    type: normalizedType,
    type_urn: rawType,
    subtype: String(item.subtype || ""),
    disambiguation: String(item.disambiguation || ""),
    popularity: item.popularity ?? null,
    properties: {
      description: String(props.description || props.plot_summary || "").slice(
        0,
        1000
      ),
      plot_summary: String(props.plot_summary || "").slice(0, 1500),
      genre_description: String(props.genre_description || ""),
      genres: props.genres || [],
      keywords: props.keywords || [],
      release_year: props.release_year || props.release_date || "",
      duration: props.duration || "",
      content_rating: props.content_rating || "",
      production_companies: props.production_companies || [],
      filming_location: props.filming_location || [],
      release_country: props.release_country || "",
      image,
    },
    tags,
    external,
    explainability: item.explainability || props.explainability || null,
  };
}

function extractEntities(payload: Record<string, unknown>): Record<string, unknown>[] {
  const container = (payload.results ?? payload) as unknown;
  if (Array.isArray(container)) {
    return container.filter(
      (i): i is Record<string, unknown> => Boolean(i && typeof i === "object")
    );
  }
  if (container && typeof container === "object") {
    const obj = container as Record<string, unknown>;
    const list = obj.entities ?? obj.items ?? [];
    if (Array.isArray(list)) {
      return list.filter(
        (i): i is Record<string, unknown> => Boolean(i && typeof i === "object")
      );
    }
  }
  return [];
}

export async function handleCulturalRecommend(
  data: Record<string, unknown>
): Promise<Record<string, unknown>> {
  let queries = data.queries as string[] | undefined;
  if (!queries && data.query) {
    queries = [String(data.query)];
  }
  const seedType = String(data.seed_type || "artist");
  const targetType = String(data.target_type || "artist");
  const explainability = Boolean(data.explainability);
  const location = String(data.location || "").trim();

  if (!Array.isArray(queries) || queries.length === 0 || !String(queries[0]).trim()) {
    return { error: "Enter an interest to search for." };
  }
  if (!ALLOWED_CATEGORIES[seedType] || !ALLOWED_CATEGORIES[targetType]) {
    return { error: "Unsupported entity category." };
  }

  const qloo = new QlooProvider();
  const seedIds: string[] = [];
  const safeSeeds: Array<{ name: string; entity_id: string }> = [];
  let lastError: unknown = null;

  for (const q of queries.slice(0, 5)) {
    if (typeof q !== "string" || !q.trim()) continue;
    try {
      const searchRes = await qloo.search(q.trim(), {
        types: ALLOWED_CATEGORIES[seedType],
        take: 1,
      });
      const entities = extractEntities(searchRes);
      if (entities.length > 0) {
        const s = entities[0];
        const sId = s.entity_id || s.id;
        if (sId) {
          seedIds.push(String(sId));
          safeSeeds.push({
            name: String(s.name || q).slice(0, 200),
            entity_id: String(sId),
          });
        }
      }
    } catch (err) {
      lastError = err;
    }
  }

  if (seedIds.length === 0) {
    if (lastError) return { error: safeExceptionMessage(lastError) };
    return { error: "Qloo found no matching entity. Try a different name." };
  }

  const params: Record<string, unknown> = {
    "filter.type": ALLOWED_CATEGORIES[targetType],
    "signal.interests.entities": seedIds.length > 1 ? seedIds : seedIds[0],
    take: 12,
  };
  if (explainability) params["feature.explainability"] = "true";
  if (location) params["filter.location.query"] = location;

  try {
    const insightRes = await qloo.insights(params);
    const recs = extractEntities(insightRes).map(serializeEntity);
    return {
      seed: safeSeeds[0] ?? { name: queries[0], entity_id: "" },
      seeds: safeSeeds,
      recommendations: recs,
    };
  } catch (err) {
    return { error: safeExceptionMessage(err) };
  }
}

export async function handleCulturalTrending(
  data: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const category = String(data.category || "movie");
  if (!ALLOWED_CATEGORIES[category]) {
    return { error: "Unsupported category." };
  }
  const qloo = new QlooProvider();
  try {
    const res = await qloo.trending(category, { take: 12 });
    return { recommendations: extractEntities(res).map(serializeEntity) };
  } catch (err) {
    return { error: safeExceptionMessage(err) };
  }
}

export async function handleCulturalGeographic(
  data: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const location = String(data.location || "");
  const seedId = String(data.seed_entity_id || "");
  const targetType = String(data.target_type || "movie");
  if (!location || !seedId || !ALLOWED_CATEGORIES[targetType]) {
    return {
      error: "Location, seed entity ID, and valid target category are required.",
    };
  }
  const qloo = new QlooProvider();
  try {
    const res = await qloo.geographic(location, seedId, targetType, { take: 12 });
    return { recommendations: extractEntities(res).map(serializeEntity) };
  } catch (err) {
    return { error: safeExceptionMessage(err) };
  }
}

export async function handleCulturalCompare(
  data: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const entityIds = data.entity_ids;
  const targetType = String(data.target_type || "movie");
  if (
    !Array.isArray(entityIds) ||
    entityIds.length === 0 ||
    !ALLOWED_CATEGORIES[targetType]
  ) {
    return {
      error: "Entity IDs list and valid target category are required.",
    };
  }
  const qloo = new QlooProvider();
  try {
    const res = await qloo.compare(entityIds.map(String), targetType, {
      take: 12,
    });
    return { recommendations: extractEntities(res).map(serializeEntity) };
  } catch (err) {
    return { error: safeExceptionMessage(err) };
  }
}

export function handleCulturalFavoritesGet(
  memoryStore: MemoryStore
): Record<string, unknown> {
  const favs: unknown[] = [];
  for (const mem of memoryStore.listMemories("cultural_favorite")) {
    try {
      favs.push(JSON.parse(mem.value));
    } catch {
      // ignore
    }
  }
  return { favorites: favs };
}

export function handleCulturalFavoritesPost(
  data: Record<string, unknown>,
  memoryStore: MemoryStore
): Record<string, unknown> {
  const entityData = data.entity as Record<string, unknown> | undefined;
  if (!entityData || typeof entityData !== "object" || !entityData.entity_id) {
    return { error: "Valid entity data with entity_id is required." };
  }
  const eid = String(entityData.entity_id);
  const success = memoryStore.saveMemory(
    `fav_${eid}`,
    JSON.stringify(entityData),
    "cultural_favorite"
  );
  return { success };
}

export function handleCulturalFavoritesDelete(
  entityId: string,
  memoryStore: MemoryStore
): Record<string, unknown> {
  const success = entityId ? memoryStore.deleteMemory(`fav_${entityId}`) : false;
  return { success };
}
