export type BrandingThemePackId = "mcu_default" | "original_neutral";

export type CanonicalFaceId =
  | "face_vision"
  | "face_jarvis"
  | "face_friday"
  | "face_edith"
  | "face_u"
  | "face_dume"
  | "face_ultron"
  | "face_jocasta"
  | "face_karen"
  | "face_veronica"
  | "face_griot"
  | "face_miss_minutes"
  | "face_zola"
  | "face_natalie"
  | "face_aida"
  | "face_supreme_intelligence"
  | "face_wizey"
  | "face_herbie"
  | "face_barf"
  | "face_evie"
  | "face_mainframe"
  | "face_tony_stark_ai"
  | "face_heimdall"
  | "face_tadashi";

export interface BrandingThemePack {
  id: BrandingThemePackId;
  label: string;
  description: string;
  coreDisplayName: string;
  faceDisplayNames: Record<CanonicalFaceId, string>;
}

const RAW_TO_CANONICAL_FACE_ID: Record<string, CanonicalFaceId> = {
  vision: "face_vision",
  face_vision: "face_vision",
  jarvis: "face_jarvis",
  face_jarvis: "face_jarvis",
  friday: "face_friday",
  face_friday: "face_friday",
  edith: "face_edith",
  face_edith: "face_edith",
  u: "face_u",
  face_u: "face_u",
  dume: "face_dume",
  face_dume: "face_dume",
  ultron: "face_ultron",
  face_ultron: "face_ultron",
  jocasta: "face_jocasta",
  face_jocasta: "face_jocasta",
  karen: "face_karen",
  face_karen: "face_karen",
  veronica: "face_veronica",
  face_veronica: "face_veronica",
  griot: "face_griot",
  face_griot: "face_griot",
  miss_minutes: "face_miss_minutes",
  face_miss_minutes: "face_miss_minutes",
  zola: "face_zola",
  face_zola: "face_zola",
  natalie: "face_natalie",
  face_natalie: "face_natalie",
  aida: "face_aida",
  face_aida: "face_aida",
  supreme_intelligence: "face_supreme_intelligence",
  face_supreme_intelligence: "face_supreme_intelligence",
  wizey: "face_wizey",
  face_wizey: "face_wizey",
  herbie: "face_herbie",
  face_herbie: "face_herbie",
  barf: "face_barf",
  face_barf: "face_barf",
  evie: "face_evie",
  face_evie: "face_evie",
  mainframe: "face_mainframe",
  face_mainframe: "face_mainframe",
  tony_stark_ai: "face_tony_stark_ai",
  face_tony_stark_ai: "face_tony_stark_ai",
  heimdall: "face_heimdall",
  face_heimdall: "face_heimdall",
  tadashi: "face_tadashi",
  face_tadashi: "face_tadashi",
};

export const BRANDING_THEME_PACKS: Record<BrandingThemePackId, BrandingThemePack> = {
  mcu_default: {
    id: "mcu_default",
    label: "Classic Tactical (Default)",
    description: "Default theme pack using familiar tactical codenames.",
    coreDisplayName: "V.I.S.I.O.N. Mindscape",
    faceDisplayNames: {
      face_vision: "V.I.S.I.O.N.",
      face_jarvis: "J.A.R.V.I.S.",
      face_friday: "F.R.I.D.A.Y.",
      face_edith: "E.D.I.T.H.",
      face_u: "U.",
      face_dume: "D.U.M.-E.",
      face_ultron: "U.L.T.R.O.N.",
      face_jocasta: "J.O.C.A.S.T.A.",
      face_karen: "K.A.R.E.N.",
      face_veronica: "V.E.R.O.N.I.C.A.",
      face_griot: "G.R.I.O.T.",
      face_miss_minutes: "Miss Minutes",
      face_zola: "Z.O.L.A.",
      face_natalie: "N.A.T.A.L.I.E.",
      face_aida: "A.I.D.A.",
      face_supreme_intelligence: "Supreme Intelligence",
      face_wizey: "W.I.Z.E.Y.",
      face_herbie: "H.E.R.B.I.E.",
      face_barf: "B.A.R.F.",
      face_evie: "E.V.I.E.",
      face_mainframe: "Mainframe",
      face_tony_stark_ai: "Stark AI",
      face_heimdall: "H.E.I.M.D.A.L.L.",
      face_tadashi: "Tadashi",
    },
  },
  original_neutral: {
    id: "original_neutral",
    label: "Original Neutral (IP-Free)",
    description: "Original brand-safe display names decoupled from any third-party franchise.",
    coreDisplayName: "Mindscape Core",
    faceDisplayNames: {
      face_vision: "Solace Core",
      face_jarvis: "Aegis",
      face_friday: "Tempo",
      face_edith: "Optic",
      face_u: "Ledger",
      face_dume: "Servo",
      face_ultron: "RedTeam Sim",
      face_jocasta: "Warden",
      face_karen: "Mentor",
      face_veronica: "Anchor",
      face_griot: "Draft",
      face_miss_minutes: "Chrono",
      face_zola: "Vault",
      face_natalie: "Spark",
      face_aida: "Canvas",
      face_supreme_intelligence: "Oracle",
      face_wizey: "Hearth",
      face_herbie: "Rover",
      face_barf: "Prism",
      face_evie: "Beacon",
      face_mainframe: "Fleet",
      face_tony_stark_ai: "Forge",
      face_heimdall: "Watch",
      face_tadashi: "Pulse",
    },
  },
};

let activeThemePackId: BrandingThemePackId = "mcu_default";

export function getActiveThemePackId(): BrandingThemePackId {
  return activeThemePackId;
}

export function setActiveThemePack(themePackId: BrandingThemePackId): BrandingThemePack {
  if (!BRANDING_THEME_PACKS[themePackId]) {
    throw new Error(`Unknown branding theme pack: ${themePackId}`);
  }
  activeThemePackId = themePackId;
  return BRANDING_THEME_PACKS[activeThemePackId];
}

export function getThemePackInfo(themePackId?: BrandingThemePackId): BrandingThemePack {
  return BRANDING_THEME_PACKS[themePackId || activeThemePackId];
}

export function getInternalFaceId(agentOrFaceId: string): CanonicalFaceId | null {
  const key = String(agentOrFaceId || "").trim().toLowerCase();
  return RAW_TO_CANONICAL_FACE_ID[key] || null;
}

export function resolveFaceDisplayName(
  agentOrFaceId: string,
  themePackOverride?: BrandingThemePackId
): string {
  const canonical = getInternalFaceId(agentOrFaceId);
  const pack = getThemePackInfo(themePackOverride);
  if (canonical) {
    return pack.faceDisplayNames[canonical];
  }
  return String(agentOrFaceId || "Core").trim();
}
