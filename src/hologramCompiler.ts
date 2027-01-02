import {
  AudienceTier,
  getMindscapeAgentMeta,
  MCU_24_AI_ROSTER,
  MindscapeAgentId,
  MINDSCAPE_AGENTS,
  resolveAudienceTier,
  VisionEngineName,
} from "./mindscape.js";
import { attachSearchMetadata } from "./epistemic.js";

export type HologramMode =
  | "EARTH_GLOBE"
  | "IMAGE_TO_3D_MESH"
  | "PROCEDURAL_3D_CAD"
  | "TELEMETRY_TOPOLOGY"
  | "AI_CORE";

export type ProjectionStyle = "STANDARD_3D" | "PEPPERS_GHOST_4WAY";

export type ProceduralShapeKind =
  | "sphere"
  | "box"
  | "cylinder"
  | "torus"
  | "cone"
  | "icosahedron";

export interface EarthMarker {
  label: string;
  lat: number;
  lon: number;
}

export interface EarthTargetPayload {
  locationName: string;
  lat: number;
  lon: number;
  zoomAltitude: number;
  markers: EarthMarker[];
}

export interface Image2DExtrusionPayload {
  extrusionDepth: number;
  wireframeOverlay: boolean;
  sourceLabel?: string;
}

export interface ProceduralPrimitiveSpec {
  shape: ProceduralShapeKind;
  position: [number, number, number];
  rotation: [number, number, number];
  scale: [number, number, number];
  wireframe: boolean;
  label?: string;
  color?: string;
}

export interface TelemetryNodeSpec {
  id: string;
  status: string;
  metric: string;
}

export interface TelemetryLinkSpec {
  source: string;
  target: string;
}

export interface TelemetryGraphPayload {
  nodes: TelemetryNodeSpec[];
  links: TelemetryLinkSpec[];
}

export interface HologramPayload {
  earthTarget?: EarthTargetPayload | null;
  image2DExtrusion?: Image2DExtrusionPayload | null;
  proceduralPrimitives?: ProceduralPrimitiveSpec[];
  telemetryGraph?: TelemetryGraphPayload | null;
}

export interface HardwareOrAppActionSpec {
  triggered: boolean;
  targetAppOrDevice: string;
  action: string;
  requiresUserConfirmation: boolean;
}

export interface ParallelSubAgentSpec {
  aiName: string;
  task: string;
  status: "DONE";
  engine?: string;
}

export interface HologramStructuredPayload {
  domainData: Record<string, unknown>;
  spatialOrStructuralData: HologramPayload;
}

export interface HolographicOutputContract {
  selectedAI: string;
  activeEngine: VisionEngineName;
  audienceTier: AudienceTier;
  hudAccentColor: string;
  voiceProfile: string;
  parallelSubAgents: ParallelSubAgentSpec[];
  hologramMode: HologramMode;
  projectionStyle: ProjectionStyle;
  hologramPayload: HologramPayload;
  payload: HologramStructuredPayload;
  hardwareOrAppAction: HardwareOrAppActionSpec;
  spokenResponse: string;
}

export interface CompileHologramInput {
  userMessage: string;
  spokenResponse: string;
  agentId: MindscapeAgentId | string;
  personaCodename?: string | null;
  audienceTier?: AudienceTier;
  parallelSubAgents?: ParallelSubAgentSpec[];
  domainData?: Record<string, unknown>;
  hasImages?: boolean;
  imageLabel?: string;
  projectionStyle?: string;
  toolsUsed?: string[];
  toolExecutions?: Array<{
    tool: string;
    arguments?: Record<string, unknown>;
    result?: unknown;
  }>;
  deviceBridgeActions?: Array<Record<string, unknown>>;
  connectedDevicesCount?: number;
  hubConnected?: boolean;
  wearableConnected?: boolean;
  userHomeCity?: string;
  liveGps?: { lat: number; lon: number; label?: string } | null;
}

export const OTUOKE_BAYELSA_ANCHOR: EarthTargetPayload = {
  locationName: "Otuoke, Bayelsa, Nigeria",
  lat: 4.7897,
  lon: 6.3208,
  zoomAltitude: 1.45,
  markers: [
    {
      label: "Otuoke, Bayelsa (FUO)",
      lat: 4.7897,
      lon: 6.3208,
    },
  ],
};

export const GLOBAL_ORBIT_ANCHOR: EarthTargetPayload = {
  locationName: "Global Orbit (Set home city or enable GPS)",
  lat: 0,
  lon: 0,
  zoomAltitude: 3.1,
  markers: [],
};

interface KnownLocationEntry {
  aliases: string[];
  locationName: string;
  lat: number;
  lon: number;
  zoomAltitude: number;
}

const KNOWN_EARTH_LOCATIONS: KnownLocationEntry[] = [
  {
    aliases: ["otuoke", "fuo", "federal university otuoke"],
    locationName: "Otuoke, Bayelsa, Nigeria",
    lat: 4.7897,
    lon: 6.3208,
    zoomAltitude: 1.35,
  },
  {
    aliases: ["yenagoa", "bayelsa"],
    locationName: "Yenagoa, Bayelsa, Nigeria",
    lat: 4.9267,
    lon: 6.2676,
    zoomAltitude: 1.45,
  },
  {
    aliases: ["port harcourt", "portharcourt", "ph city", "rivers state"],
    locationName: "Port Harcourt, Nigeria",
    lat: 4.8156,
    lon: 7.0498,
    zoomAltitude: 1.4,
  },
  {
    aliases: ["lagos", "ikeja", "lekki", "victoria island"],
    locationName: "Lagos, Nigeria",
    lat: 6.5244,
    lon: 3.3792,
    zoomAltitude: 1.4,
  },
  {
    aliases: ["abuja", "fct abuja"],
    locationName: "Abuja, Nigeria",
    lat: 9.0765,
    lon: 7.3986,
    zoomAltitude: 1.4,
  },
  {
    aliases: ["ilorin", "unilorin", "kwara"],
    locationName: "Ilorin, Kwara, Nigeria",
    lat: 8.4799,
    lon: 4.5418,
    zoomAltitude: 1.45,
  },
  {
    aliases: ["nigeria"],
    locationName: "Nigeria",
    lat: 9.082,
    lon: 8.6753,
    zoomAltitude: 2.35,
  },
  {
    aliases: ["london", "united kingdom", "uk", "greenwich"],
    locationName: "London, United Kingdom",
    lat: 51.5072,
    lon: -0.1276,
    zoomAltitude: 1.45,
  },
  {
    aliases: ["new york", "nyc", "manhattan"],
    locationName: "New York, United States",
    lat: 40.7128,
    lon: -74.006,
    zoomAltitude: 1.45,
  },
  {
    aliases: ["malibu", "los angeles", "san francisco", "california"],
    locationName: "California Coast, United States",
    lat: 34.0259,
    lon: -118.7798,
    zoomAltitude: 1.5,
  },
  {
    aliases: ["tokyo", "japan"],
    locationName: "Tokyo, Japan",
    lat: 35.6762,
    lon: 139.6503,
    zoomAltitude: 1.45,
  },
  {
    aliases: ["paris", "france"],
    locationName: "Paris, France",
    lat: 48.8566,
    lon: 2.3522,
    zoomAltitude: 1.45,
  },
  {
    aliases: ["dubai", "uae"],
    locationName: "Dubai, UAE",
    lat: 25.2048,
    lon: 55.2708,
    zoomAltitude: 1.45,
  },
  {
    aliases: ["singapore"],
    locationName: "Singapore",
    lat: 1.3521,
    lon: 103.8198,
    zoomAltitude: 1.35,
  },
  {
    aliases: ["nairobi", "kenya"],
    locationName: "Nairobi, Kenya",
    lat: -1.2921,
    lon: 36.8219,
    zoomAltitude: 1.45,
  },
  {
    aliases: ["cairo", "egypt"],
    locationName: "Cairo, Egypt",
    lat: 30.0444,
    lon: 31.2357,
    zoomAltitude: 1.45,
  },
  {
    aliases: ["johannesburg", "cape town", "south africa"],
    locationName: "Johannesburg, South Africa",
    lat: -26.2041,
    lon: 28.0473,
    zoomAltitude: 1.5,
  },
  {
    aliases: ["africa", "west africa"],
    locationName: "West Africa Corridor",
    lat: 6.5244,
    lon: 3.3792,
    zoomAltitude: 2.8,
  },
  {
    aliases: ["earth", "globe", "global", "orbit", "satellite", "world"],
    locationName: "Global Orbit",
    lat: 0,
    lon: 0,
    zoomAltitude: 3.1,
  },
];

export const AGENT_TO_ENGINE: Record<string, VisionEngineName> = {
  vision: "Core",
  jarvis: "Core",
  friday: "Voice/UI",
  edith: "Search",
  u: "Memory",
  dume: "Builder/3D",
  ultron: "Safety",
  jocasta: "Safety",
  karen: "Voice/UI",
  veronica: "Safety",
  griot: "Builder/3D",
  miss_minutes: "Memory",
  zola: "Memory",
  natalie: "Core",
  aida: "Memory",
  supreme_intelligence: "Core",
  wizey: "Home",
  herbie: "Search",
  barf: "Memory",
  evie: "Voice/UI",
  mainframe: "Wearable",
  tony_stark_ai: "Builder/3D",
  heimdall: "Wearable",
  tadashi: "Wearable",
  tempad: "Memory",
  worldmind: "Search",
  reserved: "Core",
};

export const HOLOGRAPHIC_OS_SYSTEM_DIRECTIVE =
  "V.I.S.I.O.N. v7 OS Lock: NEVER use generic AI filler ('As an AI', 'Certainly!', 'Sure thing!', 'Switching to...'). Become the routed MCU specialist immediately. " +
  "Calibrate vocabulary via Audience Tier (plainspoken / builder / deep_tech) and honor 'keep it simple' or 'raw logs' / 'full code' overrides immediately. " +
  "Maintain unified SQLite WAL memory continuity across all 24 Faces. K.E.V.I.N. Protocol: read/diagnostic/research immediate; hardware/write/smart-home/MyApps actuation requires explicit confirmation. " +
  "Spatial HUD modes: EARTH_GLOBE (resolve strictly from explicit location, live GPS, or active user home_city — never hardcode Otuoke), IMAGE_TO_3D_MESH, PROCEDURAL_3D_CAD, TELEMETRY_TOPOLOGY, AI_CORE. " +
  "NEVER output fabricated Dropbox or external .stl/.glb model URLs — prefer generate_3d_script for the built-in in-app 3D viewer. Real interactive HTML/SVG widgets or verified https:// iframe embeds render inside the sandboxed in-app display, never as raw code text. " +
  "COMPLETENESS & LINK INTEGRITY: Always finish your answer completely (never cut off mid-list or mid-sentence). Only output URLs that were returned by tools or exact verified root domains — never invent deep links or guess file paths. Never say 'click here', 'tap here', or 'press the link below' unless an actual clickable link or action card is included in the same message.";

function clampNumber(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

export function resolveVoiceProfileId(agentId: string): string {
  const clean = (agentId || "vision").toLowerCase().trim() || "vision";
  const meta = getMindscapeAgentMeta(clean);
  return `${meta.voiceTag} :: piper:${meta.piperModel}`;
}

export function resolveActiveEngine(
  agentId: string,
  hologramMode: HologramMode,
  toolsUsed: string[] = []
): VisionEngineName {
  if (hologramMode === "PROCEDURAL_3D_CAD") return "Builder/3D";
  if (hologramMode === "EARTH_GLOBE" && toolsUsed.includes("web_search_quick")) return "Search";
  if (toolsUsed.some((t) => t === "generate_3d_script" || t === "simulate_kinematics")) {
    return "Builder/3D";
  }
  if (toolsUsed.some((t) => t === "web_search_quick" || t === "web_fetch_extract" || t === "open_app_or_url")) {
    return "Search";
  }
  if (toolsUsed.some((t) => t === "save_memory" || t === "list_memories" || t === "recall_memory")) {
    return "Memory";
  }
  if (toolsUsed.some((t) => t === "redteam_audit" || t === "scan_secrets" || t === "create_snapshot" || t === "rollback_snapshot")) {
    return "Safety";
  }
  if (toolsUsed.some((t) => t === "home_assistant_command" || t === "device_bridge_command")) {
    return "Home";
  }
  return AGENT_TO_ENGINE[agentId] || "Core";
}

export function parseEarthTarget(
  userMessage: string,
  combinedText: string,
  options?: { userHomeCity?: string; liveGps?: { lat: number; lon: number; label?: string } | null }
): EarthTargetPayload {
  const explicitCoords =
    /\blat(?:itude)?\s*[:=]?\s*(-?\d{1,2}(?:\.\d+)?)\s*[,;\s]+lon(?:gitude)?\s*[:=]?\s*(-?\d{1,3}(?:\.\d+)?)\b/i.exec(
      userMessage
    ) ||
    /\b(-?\d{1,2}\.\d{3,})\s*,\s*(-?\d{1,3}\.\d{3,})\b/.exec(userMessage);

  if (explicitCoords) {
    const lat = clampNumber(Number(explicitCoords[1]), -89.9, 89.9);
    const lon = clampNumber(Number(explicitCoords[2]), -180, 180);
    return {
      locationName: `Coordinates (${lat.toFixed(4)}, ${lon.toFixed(4)})`,
      lat,
      lon,
      zoomAltitude: 1.35,
      markers: [
        {
          label: `Target (${lat.toFixed(3)}, ${lon.toFixed(3)})`,
          lat,
          lon,
        },
      ],
    };
  }

  const hay = `${userMessage}\n${combinedText}`.toLowerCase();
  const matchedMarkers: EarthMarker[] = [];
  let primary: KnownLocationEntry | null = null;

  for (const loc of KNOWN_EARTH_LOCATIONS) {
    for (const alias of loc.aliases) {
      const rx = new RegExp(`\\b${alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
      if (rx.test(userMessage) || (alias !== "world" && alias !== "global" && rx.test(hay))) {
        if (!primary) {
          primary = loc;
        }
        if (!matchedMarkers.some((m) => m.label === loc.locationName)) {
          matchedMarkers.push({
            label: loc.locationName,
            lat: loc.lat,
            lon: loc.lon,
          });
        }
        break;
      }
    }
  }

  if (primary) {
    const isOrbital = /\b(?:satellite|orbit|earth|globe|worldwide|global)\b/i.test(userMessage);
    return {
      locationName: primary.locationName,
      lat: primary.lat,
      lon: primary.lon,
      zoomAltitude: clampNumber(isOrbital ? Math.max(primary.zoomAltitude, 2.6) : primary.zoomAltitude, 1.15, 3.5),
      markers: matchedMarkers.slice(0, 5),
    };
  }

  if (options?.liveGps && Number.isFinite(options.liveGps.lat) && Number.isFinite(options.liveGps.lon)) {
    const label = options.liveGps.label || "Live GPS Position";
    return {
      locationName: label,
      lat: clampNumber(options.liveGps.lat, -90, 90),
      lon: clampNumber(options.liveGps.lon, -180, 180),
      zoomAltitude: 1.45,
      markers: [{ label, lat: options.liveGps.lat, lon: options.liveGps.lon }],
    };
  }

  const homeCityLower = String(options?.userHomeCity || "").trim().toLowerCase();
  if (homeCityLower) {
    for (const loc of KNOWN_EARTH_LOCATIONS) {
      if (loc.aliases.some((alias) => homeCityLower.includes(alias))) {
        return {
          locationName: loc.locationName,
          lat: loc.lat,
          lon: loc.lon,
          zoomAltitude: loc.zoomAltitude,
          markers: [{ label: loc.locationName, lat: loc.lat, lon: loc.lon }],
        };
      }
    }
  }

  return {
    ...GLOBAL_ORBIT_ANCHOR,
    markers: [...GLOBAL_ORBIT_ANCHOR.markers],
  };
}

export function buildProceduralPrimitivesForSubject(subjectText: string): ProceduralPrimitiveSpec[] {
  const s = subjectText.toLowerCase();

  if (/\b(?:arc\s*reactor|reactor|fusion|core|tokamak)\b/.test(s)) {
    return [
      { shape: "torus", position: [0, 0.9, 0], rotation: [Math.PI / 2, 0, 0], scale: [1.15, 1.15, 0.32], wireframe: false, label: "outer_coil_ring" },
      { shape: "torus", position: [0, 0.9, 0], rotation: [Math.PI / 2, 0, 0.45], scale: [0.76, 0.76, 0.24], wireframe: true, label: "palladium_containment" },
      { shape: "icosahedron", position: [0, 0.9, 0], rotation: [0.2, 0.4, 0], scale: [0.42, 0.42, 0.42], wireframe: false, label: "plasma_core" },
      { shape: "cylinder", position: [0, 0.25, 0], rotation: [0, 0, 0], scale: [1.3, 0.22, 1.3], wireframe: false, label: "base_housing" },
      { shape: "box", position: [0.88, 0.9, 0], rotation: [0, 0, 0], scale: [0.18, 0.22, 0.34], wireframe: false, label: "shunt_east" },
      { shape: "box", position: [-0.88, 0.9, 0], rotation: [0, 0, 0], scale: [0.18, 0.22, 0.34], wireframe: false, label: "shunt_west" },
    ];
  }

  if (/\b(?:drone|quadcopter|uav|hexacopter)\b/.test(s)) {
    return [
      { shape: "box", position: [0, 0.75, 0], rotation: [0, Math.PI / 4, 0], scale: [0.75, 0.22, 0.75], wireframe: false, label: "fuselage" },
      { shape: "box", position: [0, 0.75, 0], rotation: [0, Math.PI / 4, 0], scale: [2.2, 0.08, 0.14], wireframe: false, label: "arm_diagonal_a" },
      { shape: "box", position: [0, 0.75, 0], rotation: [0, -Math.PI / 4, 0], scale: [2.2, 0.08, 0.14], wireframe: false, label: "arm_diagonal_b" },
      { shape: "torus", position: [0.78, 0.85, 0.78], rotation: [Math.PI / 2, 0, 0], scale: [0.36, 0.36, 0.08], wireframe: true, label: "rotor_front_right" },
      { shape: "torus", position: [-0.78, 0.85, 0.78], rotation: [Math.PI / 2, 0, 0], scale: [0.36, 0.36, 0.08], wireframe: true, label: "rotor_front_left" },
      { shape: "torus", position: [0.78, 0.85, -0.78], rotation: [Math.PI / 2, 0, 0], scale: [0.36, 0.36, 0.08], wireframe: true, label: "rotor_rear_right" },
      { shape: "torus", position: [-0.78, 0.85, -0.78], rotation: [Math.PI / 2, 0, 0], scale: [0.36, 0.36, 0.08], wireframe: true, label: "rotor_rear_left" },
      { shape: "sphere", position: [0, 0.56, 0.22], rotation: [0, 0, 0], scale: [0.22, 0.18, 0.22], wireframe: false, label: "gimbal_camera" },
    ];
  }

  if (/\b(?:chair|seat|stool|sofa)\b/.test(s)) {
    return [
      { shape: "box", position: [0, 0.62, 0], rotation: [0, 0, 0], scale: [0.92, 0.12, 0.92], wireframe: false, label: "seat_deck" },
      { shape: "box", position: [0, 1.15, -0.4], rotation: [0, 0, 0], scale: [0.92, 0.95, 0.12], wireframe: false, label: "backrest" },
      { shape: "cylinder", position: [-0.38, 0.3, -0.38], rotation: [0, 0, 0], scale: [0.09, 0.6, 0.09], wireframe: false, label: "leg_bl" },
      { shape: "cylinder", position: [0.38, 0.3, -0.38], rotation: [0, 0, 0], scale: [0.09, 0.6, 0.09], wireframe: false, label: "leg_br" },
      { shape: "cylinder", position: [-0.38, 0.3, 0.38], rotation: [0, 0, 0], scale: [0.09, 0.6, 0.09], wireframe: false, label: "leg_fl" },
      { shape: "cylinder", position: [0.38, 0.3, 0.38], rotation: [0, 0, 0], scale: [0.09, 0.6, 0.09], wireframe: false, label: "leg_fr" },
    ];
  }

  if (/\b(?:house|building|cabin|workshop|tower|architecture)\b/.test(s)) {
    return [
      { shape: "box", position: [0, 0.04, 0], rotation: [0, 0, 0], scale: [2.6, 0.1, 2.0], wireframe: true, label: "foundation_slab" },
      { shape: "box", position: [0, 0.6, 0], rotation: [0, 0, 0], scale: [2.1, 1.0, 1.55], wireframe: false, label: "main_structure" },
      { shape: "cone", position: [0, 1.42, 0], rotation: [0, Math.PI / 4, 0], scale: [1.75, 0.72, 1.35], wireframe: false, label: "roof_truss" },
      { shape: "box", position: [0, 0.42, 0.79], rotation: [0, 0, 0], scale: [0.42, 0.68, 0.08], wireframe: false, label: "entry_door" },
      { shape: "box", position: [-0.62, 0.68, 0.79], rotation: [0, 0, 0], scale: [0.38, 0.34, 0.06], wireframe: true, label: "window_left" },
      { shape: "box", position: [0.62, 0.68, 0.79], rotation: [0, 0, 0], scale: [0.38, 0.34, 0.06], wireframe: true, label: "window_right" },
    ];
  }

  if (/\b(?:coffee\s+mug|mug|tea\s*cup|coffee\s+cup)\b/.test(s)) {
    return [
      { shape: "cylinder", position: [0, 0.14, 0], rotation: [0, 0, 0], scale: [0.64, 0.12, 0.64], wireframe: false, label: "base_foot_ring" },
      { shape: "cylinder", position: [0, 0.88, 0], rotation: [0, 0, 0], scale: [0.72, 1.4, 0.72], wireframe: false, label: "ceramic_cup_body" },
      { shape: "torus", position: [0, 1.56, 0], rotation: [Math.PI / 2, 0, 0], scale: [0.7, 0.7, 0.08], wireframe: false, label: "lip_rim_torus" },
      { shape: "cylinder", position: [0, 1.42, 0], rotation: [0, 0, 0], scale: [0.62, 0.06, 0.62], wireframe: false, label: "coffee_liquid_surface" },
      { shape: "box", position: [0.82, 1.24, 0], rotation: [0, 0, 0], scale: [0.34, 0.11, 0.14], wireframe: false, label: "handle_upper_lug" },
      { shape: "cylinder", position: [0.98, 0.88, 0], rotation: [0, 0, 0], scale: [0.14, 0.72, 0.14], wireframe: false, label: "handle_grip_arc" },
      { shape: "box", position: [0.8, 0.52, 0], rotation: [0, 0, 0], scale: [0.34, 0.11, 0.14], wireframe: false, label: "handle_lower_lug" },
    ];
  }

  if (/\b(?:solar\s+panel|photovoltaic|pv\s+panel|solar\s+array|solar\s+module)\b/.test(s)) {
    return [
      { shape: "box", position: [0, 0.12, 0], rotation: [0, 0, 0], scale: [1.55, 0.12, 1.2], wireframe: false, label: "mounting_base_rail" },
      { shape: "cylinder", position: [-0.52, 0.52, -0.32], rotation: [-0.25, 0, 0], scale: [0.1, 0.85, 0.1], wireframe: false, label: "rear_tilt_strut_left" },
      { shape: "cylinder", position: [0.52, 0.52, -0.32], rotation: [-0.25, 0, 0], scale: [0.1, 0.85, 0.1], wireframe: false, label: "rear_tilt_strut_right" },
      { shape: "box", position: [0, 0.88, 0], rotation: [0.52, 0, 0], scale: [1.95, 0.08, 1.4], wireframe: false, label: "aluminum_frame_tray" },
      { shape: "box", position: [0, 0.93, 0.02], rotation: [0.52, 0, 0], scale: [1.82, 0.05, 1.26], wireframe: true, label: "photovoltaic_cell_matrix" },
      { shape: "box", position: [0, 0.25, -0.1], rotation: [0, 0, 0], scale: [0.42, 0.18, 0.3], wireframe: false, label: "junction_inverter_box" },
    ];
  }

  if (/\b(?:vase|bottle|flask|pitcher|carafe)\b/.test(s)) {
    return [
      { shape: "cylinder", position: [0, 0.14, 0], rotation: [0, 0, 0], scale: [0.76, 0.14, 0.76], wireframe: false, label: "vessel_base_pad" },
      { shape: "cylinder", position: [0, 0.68, 0], rotation: [0, 0, 0], scale: [0.95, 0.96, 0.95], wireframe: false, label: "lower_curved_body" },
      { shape: "cone", position: [0, 1.38, 0], rotation: [0, 0, 0], scale: [0.95, 0.48, 0.95], wireframe: false, label: "shoulder_taper_cone" },
      { shape: "cylinder", position: [0, 1.72, 0], rotation: [0, 0, 0], scale: [0.36, 0.44, 0.36], wireframe: false, label: "neck_cylinder" },
      { shape: "torus", position: [0, 1.94, 0], rotation: [Math.PI / 2, 0, 0], scale: [0.4, 0.4, 0.08], wireframe: false, label: "top_lip_collar" },
    ];
  }

  if (
    (/\b(?:human|human_figure|person|avatar|figure|mannequin|human\s+body)\b/.test(s) ||
      (!/\biron\s+man\b/.test(s) && /\b(?:man|woman|boy|girl|astronaut|athlete|soldier|dancer)\b/.test(s))) &&
    !/\b(?:robot|android|mech|mecha|cyborg|robot_arm|visor)\b/.test(s)
  ) {
    return [
      { shape: "sphere", position: [0, 1.92, 0], rotation: [0, 0, 0], scale: [0.34, 0.36, 0.34], wireframe: false, label: "human_head" },
      { shape: "cylinder", position: [0, 1.66, 0], rotation: [0, 0, 0], scale: [0.15, 0.16, 0.15], wireframe: false, label: "neck_column" },
      { shape: "box", position: [0, 1.32, 0], rotation: [0, 0, 0], scale: [0.48, 0.56, 0.28], wireframe: false, label: "chest_torso" },
      { shape: "box", position: [0, 0.94, 0], rotation: [0, 0, 0], scale: [0.4, 0.22, 0.26], wireframe: false, label: "waist_pelvis" },
      { shape: "cylinder", position: [-0.34, 1.24, 0], rotation: [0, 0, -0.08], scale: [0.13, 0.54, 0.13], wireframe: false, label: "arm_left" },
      { shape: "cylinder", position: [0.34, 1.24, 0], rotation: [0, 0, 0.08], scale: [0.13, 0.54, 0.13], wireframe: false, label: "arm_right" },
      { shape: "cylinder", position: [-0.14, 0.48, 0], rotation: [0, 0, 0], scale: [0.16, 0.74, 0.16], wireframe: false, label: "leg_left" },
      { shape: "cylinder", position: [0.14, 0.48, 0], rotation: [0, 0, 0], scale: [0.16, 0.74, 0.16], wireframe: false, label: "leg_right" },
      { shape: "box", position: [-0.14, 0.08, 0.06], rotation: [0, 0, 0], scale: [0.14, 0.08, 0.24], wireframe: false, label: "foot_left" },
      { shape: "box", position: [0.14, 0.08, 0.06], rotation: [0, 0, 0], scale: [0.14, 0.08, 0.24], wireframe: false, label: "foot_right" },
    ];
  }

  if (/\b(?:car|vehicle|sedan|coupe|sports\s*car|truck|suv)\b/.test(s) && !/\brover\b/.test(s)) {
    return [
      { shape: "box", position: [0, 0.36, 0], rotation: [0, 0, 0], scale: [1.02, 0.34, 1.92], wireframe: false, label: "wide_body_chassis" },
      { shape: "box", position: [0, 0.7, -0.08], rotation: [0, 0, 0], scale: [0.78, 0.36, 0.86], wireframe: false, label: "cockpit_greenhouse" },
      { shape: "box", position: [0, 0.9, -0.08], rotation: [0, 0, 0], scale: [0.72, 0.06, 0.78], wireframe: false, label: "roof_plate" },
      { shape: "cylinder", position: [-0.56, 0.28, 0.64], rotation: [0, 0, Math.PI / 2], scale: [0.36, 0.2, 0.36], wireframe: false, label: "wheel_front_left" },
      { shape: "cylinder", position: [0.56, 0.28, 0.64], rotation: [0, 0, Math.PI / 2], scale: [0.36, 0.2, 0.36], wireframe: false, label: "wheel_front_right" },
      { shape: "cylinder", position: [-0.56, 0.28, -0.64], rotation: [0, 0, Math.PI / 2], scale: [0.36, 0.2, 0.36], wireframe: false, label: "wheel_rear_left" },
      { shape: "cylinder", position: [0.56, 0.28, -0.64], rotation: [0, 0, Math.PI / 2], scale: [0.36, 0.2, 0.36], wireframe: false, label: "wheel_rear_right" },
      { shape: "box", position: [0, 0.64, -0.88], rotation: [0, 0, 0], scale: [1.06, 0.08, 0.24], wireframe: false, label: "rear_spoiler_wing" },
    ];
  }

  if (/\b(?:rover|robot|robot_arm|arm|kinematics|servo|actuator)\b/.test(s)) {
    return [
      { shape: "box", position: [0, 0.55, 0], rotation: [0, 0, 0], scale: [1.5, 0.32, 0.96], wireframe: false, label: "chassis_frame" },
      { shape: "cylinder", position: [-0.52, 0.25, 0.55], rotation: [Math.PI / 2, 0, 0], scale: [0.28, 0.16, 0.28], wireframe: false, label: "wheel_fl" },
      { shape: "cylinder", position: [0.52, 0.25, 0.55], rotation: [Math.PI / 2, 0, 0], scale: [0.28, 0.16, 0.28], wireframe: false, label: "wheel_fr" },
      { shape: "cylinder", position: [-0.52, 0.25, -0.55], rotation: [Math.PI / 2, 0, 0], scale: [0.28, 0.16, 0.28], wireframe: false, label: "wheel_rl" },
      { shape: "cylinder", position: [0.52, 0.25, -0.55], rotation: [Math.PI / 2, 0, 0], scale: [0.28, 0.16, 0.28], wireframe: false, label: "wheel_rr" },
      { shape: "cylinder", position: [0.15, 0.95, 0], rotation: [0, 0, -0.25], scale: [0.14, 0.65, 0.14], wireframe: false, label: "sensor_mast" },
      { shape: "sphere", position: [0.25, 1.3, 0], rotation: [0, 0, 0], scale: [0.24, 0.2, 0.24], wireframe: true, label: "lidar_head" },
    ];
  }

  if (/\b(?:molecule|atom|crystal|chemical|dna|lattice)\b/.test(s)) {
    return [
      { shape: "icosahedron", position: [0, 0.9, 0], rotation: [0.2, 0.5, 0], scale: [0.42, 0.42, 0.42], wireframe: false, label: "nucleus" },
      { shape: "sphere", position: [0.85, 0.9, 0], rotation: [0, 0, 0], scale: [0.22, 0.22, 0.22], wireframe: false, label: "node_alpha" },
      { shape: "sphere", position: [-0.85, 0.9, 0], rotation: [0, 0, 0], scale: [0.22, 0.22, 0.22], wireframe: false, label: "node_beta" },
      { shape: "sphere", position: [0, 1.55, 0.45], rotation: [0, 0, 0], scale: [0.2, 0.2, 0.2], wireframe: false, label: "node_gamma" },
      { shape: "torus", position: [0, 0.9, 0], rotation: [Math.PI / 3, 0.4, 0], scale: [1.15, 1.15, 0.05], wireframe: true, label: "orbital_shell_a" },
      { shape: "torus", position: [0, 0.9, 0], rotation: [-Math.PI / 3, -0.4, 0], scale: [1.15, 1.15, 0.05], wireframe: true, label: "orbital_shell_b" },
    ];
  }

  if (/\b(?:table|desk|workbench)\b/.test(s)) {
    return [
      { shape: "box", position: [0, 0.88, 0], rotation: [0, 0, 0], scale: [1.8, 0.1, 1.0], wireframe: false, label: "tabletop" },
      { shape: "cylinder", position: [-0.78, 0.44, -0.38], rotation: [0, 0, 0], scale: [0.08, 0.88, 0.08], wireframe: false, label: "leg_1" },
      { shape: "cylinder", position: [0.78, 0.44, -0.38], rotation: [0, 0, 0], scale: [0.08, 0.88, 0.08], wireframe: false, label: "leg_2" },
      { shape: "cylinder", position: [-0.78, 0.44, 0.38], rotation: [0, 0, 0], scale: [0.08, 0.88, 0.08], wireframe: false, label: "leg_3" },
      { shape: "cylinder", position: [0.78, 0.44, 0.38], rotation: [0, 0, 0], scale: [0.08, 0.88, 0.08], wireframe: false, label: "leg_4" },
    ];
  }

  // Generic precision hardware / CAD prototype assembly (5 primitives)
  return [
    { shape: "cylinder", position: [0, 0.18, 0], rotation: [0, 0, 0], scale: [1.25, 0.18, 1.25], wireframe: true, label: "base_platen" },
    { shape: "box", position: [0, 0.72, 0], rotation: [0, 0.3, 0], scale: [0.95, 0.75, 0.75], wireframe: false, label: "chassis_body" },
    { shape: "torus", position: [0, 0.75, 0], rotation: [Math.PI / 2, 0, 0], scale: [0.88, 0.88, 0.08], wireframe: true, label: "tolerance_ring" },
    { shape: "cone", position: [0, 1.32, 0], rotation: [0, 0, 0], scale: [0.35, 0.42, 0.35], wireframe: false, label: "top_emitter" },
  ];
}

export function buildTelemetryTopology(input: CompileHologramInput): TelemetryGraphPayload {
  const connectedCount = input.connectedDevicesCount ?? 0;
  const hubOnline = Boolean(input.hubConnected);
  const wearableOnline = Boolean(input.wearableConnected);

  const nodes: TelemetryNodeSpec[] = [
    { id: "VISION_CORE", status: "online", metric: "1 Brain · Active" },
    {
      id: "LOCAL_HUB",
      status: hubOnline ? "online" : "standby",
      metric: hubOnline ? "Pi/Mini-PC · Zigbee/Matter" : "Not connected yet",
    },
    {
      id: "WEARABLE_LINK",
      status: wearableOnline ? "online" : "standby",
      metric: wearableOnline ? "Earbuds+Watch · Synced" : "Standby",
    },
    {
      id: "DEVICE_FLEET",
      status: connectedCount > 0 ? "online" : "standby",
      metric: `${connectedCount} active session(s)`,
    },
    {
      id: "JOCASTA_GATE",
      status: "online",
      metric: "Fail-Closed Guard",
    },
  ];

  const links: TelemetryLinkSpec[] = [
    { source: "VISION_CORE", target: "JOCASTA_GATE" },
    { source: "VISION_CORE", target: "LOCAL_HUB" },
    { source: "VISION_CORE", target: "WEARABLE_LINK" },
    { source: "LOCAL_HUB", target: "DEVICE_FLEET" },
  ];

  if (/\b(?:red[- ]?team|secret|security|scan|audit|ultron|firewall)\b/i.test(input.userMessage)) {
    nodes.push({ id: "ULTRON_SANDBOX", status: "online", metric: "Sim-Only Validator" });
    links.push({ source: "JOCASTA_GATE", target: "ULTRON_SANDBOX" });
  }

  return { nodes, links };
}

export function classifyHologramMode(input: CompileHologramInput): HologramMode {
  const msg = (input.userMessage || "").trim();
  const lower = msg.toLowerCase();
  const tools = input.toolsUsed || [];

  // 1. Visual / Image-to-3D reconstruction (IMAGE_TO_3D_MESH)
  if (
    input.hasImages ||
    tools.includes("analyze_visual_media") ||
    /\b(?:2d[- ]to[- ]3d|image[- ]to[- ]3d|reconstruct\s+(?:from\s+)?(?:photo|image|picture)|extrude\s+image|b\.?a\.?r\.?f\.?\s+(?:scan|reconstruct|mesh))\b/i.test(
      lower
    )
  ) {
    return "IMAGE_TO_3D_MESH";
  }

  // 2. Procedural 3D CAD / Physical object / Robotics kinematics
  const cadExec = (input.toolExecutions || []).find(
    (e) => e.tool === "generate_3d_script" || e.tool === "simulate_kinematics"
  );
  const cadExecResult =
    cadExec && cadExec.result && typeof cadExec.result === "object"
      ? (cadExec.result as Record<string, unknown>)
      : null;
  const cadExecFailedOrBlocked = Boolean(
    cadExecResult &&
      (cadExecResult.status === "blocked" ||
        cadExecResult.status === "error" ||
        cadExecResult.status === "degraded" ||
        cadExecResult.code === "GUEST_MODE_RESTRICTED" ||
        cadExecResult.ultron_validated === false)
  );
  const isClarificationPrompt =
    !tools.includes("generate_3d_script") &&
    /\bone quick detail before i render\b/i.test(input.spokenResponse || "");

  if (
    !cadExecFailedOrBlocked &&
    !isClarificationPrompt &&
    (tools.includes("generate_3d_script") ||
      tools.includes("simulate_kinematics") ||
      /\b(?:3d|cad|stl|mesh|three\.?js|build123d|blueprint|prototype|arc\s*reactor|reactor|chair|drone|house|table|desk|rover|robot(?:\s+arm)?|bracket|gear|helmet|spaceship|circuit\s*board|enclosure|molecule|print(?:er)?\s+bed|kinematics|servo)\b/i.test(
        lower
      ))
  ) {
    return "PROCEDURAL_3D_CAD";
  }

  // 3. Earth Globe — Cities, coordinates, satellite, route, weather, global queries
  if (
    /\b(?:weather|forecast|temperature|climate|route|directions|maps?|gps|coordinates?|lat(?:itude)?|lon(?:gitude)?|satellite|orbit|globe|earth|world|country|city|otuoke|bayelsa|yenagoa|port\s+harcourt|lagos|abuja|ilorin|nigeria|london|new\s+york|tokyo|paris|dubai|singapore|nairobi|cairo|malibu|africa)\b/i.test(
      lower
    )
  ) {
    return "EARTH_GLOBE";
  }

  // 4. Telemetry Topology — Hubs, IoT, wearables, security audits, secret scans, fleet, Zigbee/Matter
  if (
    tools.some((t) =>
      [
        "home_assistant_command",
        "device_bridge_command",
        "hardware_actuate_device",
        "wizie_smart_home",
        "mainframe_fleet_status",
        "send_device_command",
        "get_device_telemetry",
        "redteam_audit",
        "scan_secrets",
        "audit_workspace_secrets",
        "defrag_stores",
      ].includes(t)
    ) ||
    /\b(?:smart\s*home|zigbee|matter|mqtt|wi-?fi\s+hub|pi\s*hub|mini-?pc|device\s+fleet|connected\s+devices?|devices?\s+(?:are\s+)?connected|pc\s+light|desk\s+lamp|battery|storage|network\s+status|telemetry|front\s+door|living\s+room\s+light|torch|flashlight|earbuds|watch\s+vitals|heart\s+rate|spo2|security\s+audit|red[- ]?team|secret\s+scan|scan\s+secrets?|lock\s+pc|ring\s+phone|myapps|topology)\b/i.test(
      lower
    )
  ) {
    return "TELEMETRY_TOPOLOGY";
  }

  // 5. Fallback AI Core
  return "AI_CORE";
}

export function detectHardwareOrAppAction(input: CompileHologramInput): HardwareOrAppActionSpec {
  const lower = (input.userMessage || "").toLowerCase();
  const tools = input.toolsUsed || [];
  const bridgeActions = input.deviceBridgeActions || [];

  if (bridgeActions.length > 0) {
    const first = bridgeActions[0];
    return {
      triggered: true,
      targetAppOrDevice: String(first.device || first.target || "Smart Device"),
      action: String(first.action || first.command || first.type || "device_command"),
      requiresUserConfirmation: first.low_risk_reversible === true ? false : true,
    };
  }

  const openExec = (input.toolExecutions || []).find((t) => t.tool === "open_app_or_url");
  if (openExec) {
    const args = openExec.arguments || {};
    return {
      triggered: true,
      targetAppOrDevice: String(args.app || args.url || "External App"),
      action: "launch_app_or_url",
      requiresUserConfirmation: true,
    };
  }

  const hwExec = (input.toolExecutions || []).find(
    (t) =>
      t.tool === "hardware_actuate_device" ||
      t.tool === "send_device_command" ||
      (t.tool === "wizie_smart_home" &&
        !["list", "status"].includes(String(t.arguments?.action || "list").toLowerCase()))
  );
  if (hwExec) {
    const res = (hwExec.result && typeof hwExec.result === "object"
      ? hwExec.result
      : {}) as Record<string, unknown>;
    const args = hwExec.arguments || {};
    const requiresConfirm =
      res.requires_confirmation !== undefined
        ? Boolean(res.requires_confirmation)
        : res.status === "confirmation_required";
    return {
      triggered: Boolean(res.bridge_executed || res.delivered || res.status === "dispatched_to_hub_ws"),
      targetAppOrDevice: String(
        res.target_device || res.device_name || args.target_device || args.device_id || "Hardware Device"
      ),
      action: String(res.proposed_action || args.action || args.command || "hardware_actuation"),
      requiresUserConfirmation: requiresConfirm,
    };
  }

  if (tools.some((t) => ["home_assistant_command", "device_bridge_command"].includes(t))) {
    return {
      triggered: true,
      targetAppOrDevice: "W.I.Z.E.Y. Home Hub",
      action: "smart_home_actuation",
      requiresUserConfirmation: true,
    };
  }

  if (tools.some((t) => ["write_file", "delete_file", "create_task", "set_reminder", "rollback_snapshot"].includes(t))) {
    const act = tools.find((t) =>
      ["write_file", "delete_file", "create_task", "set_reminder", "rollback_snapshot"].includes(t)
    ) || "state_write";
    return {
      triggered: true,
      targetAppOrDevice: "Mindscape Local Store",
      action: act,
      requiresUserConfirmation: true,
    };
  }

  const hardwarePrompt =
    /\b(?:lock|unlock|turn\s+(?:on|off)|toggle|dim|mute|ring|open\s+(?:app|door|garage|shutter)|send\s+(?:message|email|sms)|torch|flashlight)\b/i.test(
      lower
    );
  if (hardwarePrompt) {
    return {
      triggered: false,
      targetAppOrDevice: /\bdoor|light|garage|shutter|ac|fan\b/i.test(lower) ? "Home Hub Device" : "Operator Device",
      action: "awaiting_confirmation",
      requiresUserConfirmation: true,
    };
  }

  return {
    triggered: false,
    targetAppOrDevice: "None",
    action: "none",
    requiresUserConfirmation: false,
  };
}

export function resolveProjectionStyle(userMessage: string, requestedStyle?: string): ProjectionStyle {
  if (requestedStyle === "PEPPERS_GHOST_4WAY" || requestedStyle === "STANDARD_3D") {
    return requestedStyle;
  }
  if (/\b(?:pepper'?s?\s*ghost|4[- ]way\s+(?:hologram|prism|projection)|pyramid\s+projector)\b/i.test(userMessage)) {
    return "PEPPERS_GHOST_4WAY";
  }
  return "STANDARD_3D";
}

export function compileHologramContract(input: CompileHologramInput): HolographicOutputContract {
  const agentId = (input.agentId || "vision").toLowerCase().trim() || "vision";
  const meta = getMindscapeAgentMeta(agentId);
  const selectedAI = input.personaCodename || meta.codename;
  const hologramMode = classifyHologramMode(input);
  const projectionStyle = resolveProjectionStyle(input.userMessage, input.projectionStyle);
  const activeEngine = resolveActiveEngine(agentId, hologramMode, input.toolsUsed);
  const audienceTier = input.audienceTier || resolveAudienceTier(agentId, input.userMessage);
  const parallelSubAgents = Array.isArray(input.parallelSubAgents)
    ? input.parallelSubAgents.slice(0, 2)
    : [];

  let earthTarget: EarthTargetPayload | null = null;
  let image2DExtrusion: Image2DExtrusionPayload | null = null;
  let proceduralPrimitives: ProceduralPrimitiveSpec[] = [];
  let telemetryGraph: TelemetryGraphPayload | null = null;

  if (hologramMode === "EARTH_GLOBE") {
    earthTarget = parseEarthTarget(input.userMessage, input.spokenResponse, {
      userHomeCity: input.userHomeCity,
      liveGps: input.liveGps,
    });
  } else if (hologramMode === "IMAGE_TO_3D_MESH") {
    image2DExtrusion = {
      extrusionDepth: /\b(?:deep|relief|terrain|mountain|building)\b/i.test(input.userMessage) ? 1.55 : 1.15,
      wireframeOverlay: true,
      sourceLabel: input.imageLabel || "Uploaded Visual Frame",
    };
  } else if (hologramMode === "PROCEDURAL_3D_CAD") {
    const genExec = (input.toolExecutions || []).find((e) => e.tool === "generate_3d_script");
    const genRes =
      genExec && genExec.result && typeof genExec.result === "object"
        ? (genExec.result as Record<string, unknown>)
        : null;
    if (
      genRes &&
      genRes.status === "success" &&
      Array.isArray(genRes.preview_primitives) &&
      genRes.preview_primitives.length >= 3
    ) {
      proceduralPrimitives = (genRes.preview_primitives as ProceduralPrimitiveSpec[]).slice(0, 12);
    } else {
      proceduralPrimitives = buildProceduralPrimitivesForSubject(
        `${input.userMessage}\n${input.spokenResponse}`
      );
    }
  } else if (hologramMode === "TELEMETRY_TOPOLOGY") {
    telemetryGraph = buildTelemetryTopology(input);
  }

  const hologramPayload: HologramPayload = {
    earthTarget,
    image2DExtrusion,
    proceduralPrimitives,
    telemetryGraph,
  };

  const searchExec = (input.toolExecutions || []).find(
    (exec) =>
      exec.tool === "web_search_quick" ||
      exec.tool === "web_fetch_extract" ||
      exec.tool === "web_workflow"
  );
  let searchDomainMeta: Record<string, unknown> = {};
  if (searchExec && searchExec.result && typeof searchExec.result === "object") {
    const resObj = searchExec.result as Record<string, unknown>;
    const firstResUrl =
      Array.isArray(resObj.results) &&
      resObj.results[0] &&
      typeof resObj.results[0] === "object"
        ? String((resObj.results[0] as Record<string, unknown>).url || "")
        : "";
    const resolvedSource =
      typeof resObj.source === "string" && resObj.source.trim()
        ? resObj.source.trim()
        : firstResUrl || (typeof resObj.url === "string" && resObj.url.trim()) || "web_search";
    const resolvedDate =
      typeof resObj.date === "string" && resObj.date.trim()
        ? resObj.date.trim()
        : typeof resObj.timestamp === "string" && resObj.timestamp.trim()
          ? resObj.timestamp.trim().slice(0, 10)
          : undefined;
    searchDomainMeta = attachSearchMetadata({}, resolvedSource, resolvedDate);
  }

  const payload: HologramStructuredPayload = {
    domainData: {
      engineCategory: meta.mcuEngine,
      piperModel: meta.piperModel,
      voiceTag: meta.voiceTag,
      toolsUsed: input.toolsUsed || [],
      ...searchDomainMeta,
      ...(input.domainData || {}),
    },
    spatialOrStructuralData: hologramPayload,
  };

  return {
    selectedAI,
    activeEngine,
    audienceTier,
    hudAccentColor: meta.accentColor,
    voiceProfile: resolveVoiceProfileId(agentId),
    parallelSubAgents,
    hologramMode,
    projectionStyle,
    hologramPayload,
    payload,
    hardwareOrAppAction: detectHardwareOrAppAction(input),
    spokenResponse: input.spokenResponse,
  };
}

/**
 * Safely unwraps a raw Strict JSON Output Contract if an LLM returns JSON directly,
 * ensuring `spokenResponse` is always extracted for plain chat rendering and TTS
 * while malformed or partial fields are repaired via compileHologramContract().
 */
export function tryParseStrictJsonContract(
  rawText: string,
  fallbackInput: Omit<CompileHologramInput, "spokenResponse">
): { parsed: boolean; contract: HolographicOutputContract; spokenText: string } {
  const trimmed = (rawText || "").trim();
  const fenced = /```(?:json)?\s*(\{[\s\S]*"spokenResponse"[\s\S]*\})\s*```/i.exec(trimmed);
  const candidate = fenced ? fenced[1].trim() : trimmed;

  if (candidate.startsWith("{") && candidate.endsWith("}") && candidate.includes('"spokenResponse"')) {
    try {
      const obj = JSON.parse(candidate) as Partial<HolographicOutputContract>;
      if (obj && typeof obj.spokenResponse === "string" && obj.spokenResponse.trim().length > 0) {
        const spokenText = obj.spokenResponse.trim();
        const baseline = compileHologramContract({
          ...fallbackInput,
          spokenResponse: spokenText,
        });

        const validMode: HologramMode =
          obj.hologramMode &&
          ["EARTH_GLOBE", "IMAGE_TO_3D_MESH", "PROCEDURAL_3D_CAD", "TELEMETRY_TOPOLOGY", "AI_CORE"].includes(
            obj.hologramMode
          )
            ? obj.hologramMode
            : baseline.hologramMode;

        const validProj: ProjectionStyle =
          obj.projectionStyle === "PEPPERS_GHOST_4WAY" || obj.projectionStyle === "STANDARD_3D"
            ? obj.projectionStyle
            : baseline.projectionStyle;

        const normalizedSelected = String(obj.selectedAI || "").toLowerCase().replace(/[^a-z0-9]/g, "");
        const matchedAgent = [...MCU_24_AI_ROSTER, ...Object.values(MINDSCAPE_AGENTS)].find(
          (a) =>
            a.codename.toLowerCase() === String(obj.selectedAI || "").toLowerCase() ||
            a.codename.toLowerCase().replace(/[^a-z0-9]/g, "") === normalizedSelected ||
            a.id.toLowerCase() === normalizedSelected
        );

        const validTier: AudienceTier =
          obj.audienceTier === "plainspoken" || obj.audienceTier === "builder" || obj.audienceTier === "deep_tech"
            ? obj.audienceTier
            : baseline.audienceTier;

        const validSubAgents: ParallelSubAgentSpec[] = Array.isArray(obj.parallelSubAgents)
          ? obj.parallelSubAgents
              .slice(0, 2)
              .filter((s) => s && typeof s.aiName === "string" && typeof s.task === "string")
              .map((s) => ({
                aiName: String(s.aiName),
                task: String(s.task),
                status: "DONE" as const,
                engine: typeof s.engine === "string" ? s.engine : undefined,
              }))
          : baseline.parallelSubAgents;

        const mergedHologramPayload: HologramPayload = {
          earthTarget: obj.hologramPayload?.earthTarget ?? baseline.hologramPayload.earthTarget ?? null,
          image2DExtrusion: obj.hologramPayload?.image2DExtrusion ?? baseline.hologramPayload.image2DExtrusion ?? null,
          proceduralPrimitives:
            Array.isArray(obj.hologramPayload?.proceduralPrimitives) &&
            obj.hologramPayload!.proceduralPrimitives!.length >= 3
              ? obj.hologramPayload!.proceduralPrimitives!.slice(0, 12)
              : baseline.hologramPayload.proceduralPrimitives,
          telemetryGraph: obj.hologramPayload?.telemetryGraph ?? baseline.hologramPayload.telemetryGraph ?? null,
        };

        const contract: HolographicOutputContract = {
          selectedAI: matchedAgent ? matchedAgent.codename : baseline.selectedAI,
          activeEngine: baseline.activeEngine,
          audienceTier: validTier,
          hudAccentColor:
            typeof obj.hudAccentColor === "string" && /^#[0-9a-f]{3,8}$/i.test(obj.hudAccentColor)
              ? obj.hudAccentColor
              : matchedAgent?.accentColor || baseline.hudAccentColor,
          voiceProfile: typeof obj.voiceProfile === "string" && obj.voiceProfile ? obj.voiceProfile : baseline.voiceProfile,
          parallelSubAgents: validSubAgents,
          hologramMode: validMode,
          projectionStyle: validProj,
          hologramPayload: mergedHologramPayload,
          payload: {
            domainData:
              obj.payload?.domainData && typeof obj.payload.domainData === "object"
                ? { ...baseline.payload.domainData, ...obj.payload.domainData }
                : baseline.payload.domainData,
            spatialOrStructuralData: mergedHologramPayload,
          },
          hardwareOrAppAction: obj.hardwareOrAppAction ?? baseline.hardwareOrAppAction,
          spokenResponse: spokenText,
        };
        return { parsed: true, contract, spokenText };
      }
    } catch {
      // fall through to deterministic compiler
    }
  }

  const contract = compileHologramContract({
    ...fallbackInput,
    spokenResponse: rawText,
  });
  return { parsed: false, contract, spokenText: rawText };
}
