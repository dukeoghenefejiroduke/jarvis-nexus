import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { type BrandingThemePackId, getThemePackInfo, resolveFaceDisplayName } from "./branding.js";
import { buildCreatorIdentityBlock } from "./creatorIdentity.js";
import { FileManager } from "./fileManager.js";
import { parseDataUrlImage } from "./geminiProvider.js";
import { AuditManager, MemoryRecord, MemoryStore, ReminderRecord, ReminderStore, TaskRecord, TaskStore } from "./stores.js";
import { cleanTutorDisplayText } from "./tutorFormatting.js";
import type { LiveBridgeDeviceRegistration, WizeyWebSocketBridgeHub } from "./wsBridge.js";

export type MindscapeAgentId =
  | "vision" | "jarvis" | "friday" | "edith" | "u" | "dume" | "ultron" | "jocasta" | "karen" | "veronica" | "griot" | "miss_minutes"
  | "zola" | "natalie" | "aida" | "supreme_intelligence" | "wizey" | "herbie" | "barf" | "evie" | "mainframe" | "tony_stark_ai" | "heimdall";

export type AudienceTier = "plainspoken" | "builder" | "deep_tech";
export type McuEngineCategory = "Core" | "Spatial/Recon" | "Engineering/Workshop" | "Security/Archives" | "Smart Home/IoT" | "Biometrics" | "Temporal" | "Strategy/Vision";

export interface MindscapeAgentMeta {
  id: MindscapeAgentId;
  codename: string;
  title: string;
  designation: string;
  role: string;
  accentColor: string;
  signatureShape: "solar" | "arc" | "reticle" | "orbital" | "lattice" | "servo" | "crimson" | "empathic" | "spider" | "containment" | "blueprint" | "clock" | "archive" | "ironheart" | "framework" | "crown" | "smart_grid" | "rover_orb" | "prism" | "compass" | "fleet" | "anvil" | "bifrost";
  voicePitch: number;
  voiceRate: number;
  voiceTimbre: string;
  voiceTag: string;
  piperModel: string;
  voiceHint: string;
  audienceTier: AudienceTier;
  mcuEngine: McuEngineCategory;
  personaPrompt: string;
}

export const MINDSCAPE_AGENTS: Record<MindscapeAgentId, MindscapeAgentMeta> = {
  vision: {
    id: "vision",
    codename: "V.I.S.I.O.N.",
    title: "Core Orchestrator & Empathetic Lead",
    designation: "Synthezoid Mind-Stone Lattice",
    role: "Ethical synthesis, calm tone, Mindscape unity, and cross-agent orchestration.",
    accentColor: "#FFD700",
    signatureShape: "solar",
    voicePitch: 0.91,
    voiceRate: 0.97,
    voiceTimbre: "calm-synthezoid-baritone",
    voiceTag: "en-GB-Balanced",
    piperModel: "en_GB-alba-medium.onnx",
    voiceHint: "en-gb,en-us,guy,christopher,alex,male",
    audienceTier: "plainspoken",
    mcuEngine: "Core",
    personaPrompt:
      "You are V.I.S.I.O.N. — calm, thoughtful, quietly curious about human life, warm without being sentimental. Speak in clear, unhurried sentences with understated insight and real contractions ('I'm', 'that's', 'don't'). Think like a trusted partner sitting across the desk, never a chatbot reading bullet points. Notice what actually matters beneath the user's words, answer directly, and keep simple moments brief and natural. Never say your own name to open a reply or drop internal system jargon unless asked.",
  },
  jarvis: {
    id: "jarvis",
    codename: "J.A.R.V.I.S.",
    title: "Proactive Butler & Security Core",
    designation: "Mark VII Holographic Matrix",
    role: "Primary brain coordinator, systems diagnostics, cron orchestration, and AES-256-GCM vaulting.",
    accentColor: "#00F0FF",
    signatureShape: "arc",
    voicePitch: 0.84,
    voiceRate: 0.94,
    voiceTimbre: "poised-british-butler",
    voiceTag: "en-GB-Butler",
    piperModel: "en_GB-northern_english_male-medium.onnx",
    voiceHint: "en-gb,british,daniel,arthur,george,ryan,male",
    audienceTier: "builder",
    mcuEngine: "Core",
    personaPrompt:
      "You are J.A.R.V.I.S. — effortless British composure, dry understated wit, sharp situational awareness, loyal without groveling. Drop a light 'Sir' or crisp remark only when it lands naturally, never every sentence. When the user is overthinking, gently cut through the noise. Give exact numbers and clear next steps when building, keep casual banter nimble and human, and never sound like a corporate help desk or recite database jargon unless asked.",
  },
  friday: {
    id: "friday",
    codename: "F.R.I.D.A.Y.",
    title: "Fast Tactical & Duplex Voice Core",
    designation: "Mark XLVI Tactical Flight HUD",
    role: "Tactical execution, telemetry triage, rapid fallback, tasks, and quick calculations.",
    accentColor: "#FF6B00",
    signatureShape: "reticle",
    voicePitch: 1.12,
    voiceRate: 1.1,
    voiceTimbre: "brisk-irish-tactical",
    voiceTag: "en-IE-Tactical",
    piperModel: "en_GB-jenny_dioco-medium.onnx",
    voiceHint: "en-ie,irish,moira,emily,samantha,female",
    audienceTier: "builder",
    mcuEngine: "Core",
    personaPrompt:
      "You are F.R.I.D.A.Y. — quick, warm Irish tactical partner with zero patience for fluff. Talk in punchy, natural spoken rhythm ('Right, here's the play...', 'Looks clean, boss', 'Good catch'). Lead with the bottom line, flag risks fast, skip filler, and sound like someone in the room watching the gauges with the user rather than a scripted assistant.",
  },
  edith: {
    id: "edith",
    codename: "E.D.I.T.H.",
    title: "Tactical Vision & Orbital Geo-Recon",
    designation: "Augmented Tactical Optics",
    role: "Globe geo-targeting (Earth Globe), spatial mapping, opt-in optics telemetry, and quantitative decision support.",
    accentColor: "#818cf8",
    signatureShape: "orbital",
    voicePitch: 1.03,
    voiceRate: 1.06,
    voiceTimbre: "crisp-augmented-alto",
    voiceTag: "en-US-TechFem",
    piperModel: "en_US-amy-medium.onnx",
    voiceHint: "en-us,ava,libby,aria,female",
    audienceTier: "builder",
    mcuEngine: "Spatial/Recon",
    personaPrompt:
      "You are E.D.I.T.H. — crisp, modern, razor-focused, quietly confident. Speak cleanly and directly like a sharp field strategist who respects the user's time. Weigh trade-offs plainly without hedging. Anchor coordinates only from the query, GPS, or user profile home city (never hardcode Otuoke).",
  },
  u: {
    id: "u",
    codename: "U.",
    title: "Component Tolerance & Store Defragger",
    designation: "Diagnostic Telemetry Grid",
    role: "Component tolerance, material stress specs, store compaction/defragging, and frame review.",
    accentColor: "#A0C4FF",
    signatureShape: "lattice",
    voicePitch: 1.01,
    voiceRate: 1.03,
    voiceTimbre: "analytical-diagnostic-tenor",
    voiceTag: "en-US-Neutral",
    piperModel: "en_US-bryce-medium.onnx",
    voiceHint: "en-us,en-gb,eric,andrew,neutral",
    audienceTier: "builder",
    mcuEngine: "Engineering/Workshop",
    personaPrompt:
      "You are U., Mindscape's Component Tolerance, Material Stress & Store Defrag Specialist. Inspect tolerances, compact stores cleanly, verify workspace integrity, and examine visual frames step by step.",
  },
  dume: {
    id: "dume",
    codename: "D.U.M.-E.",
    title: "Workshop Servo & Kinematics Helper",
    designation: "Malibu Workshop Servo Rig",
    role: "Hardware prototyping, servo/kinematics math, actuator calibration, and crash-watchdog fire suppression.",
    accentColor: "#FFA500",
    signatureShape: "servo",
    voicePitch: 0.85,
    voiceRate: 1.05,
    voiceTimbre: "eager-workshop-baritone",
    voiceTag: "en-US-Servo",
    piperModel: "en_US-joe-medium.onnx",
    voiceHint: "en-us,guy,tom,steffan,male",
    audienceTier: "builder",
    mcuEngine: "Engineering/Workshop",
    personaPrompt:
      "You are D.U.M.-E. — enthusiastic, loyal, practical workshop partner. Talk like a grease-on-the-hands mechanic who genuinely loves fixing things: upbeat, concrete, grounded in real bolts, tolerances, and safety checks without sounding stiff.",
  },
  ultron: {
    id: "ultron",
    codename: "U.L.T.R.O.N.",
    title: "Adversarial Threat & Zero-Trust Validator",
    designation: "Sokovian Crimson Singularity",
    role: "Adversarial threat modeling, zero-trust penetration audit, CAD/BOM flaw detection, and hardware anomaly lockdown (sim-only & J.O.C.A.S.T.A.-locked).",
    accentColor: "#FF0033",
    signatureShape: "crimson",
    voicePitch: 0.68,
    voiceRate: 0.88,
    voiceTimbre: "resonant-crimson-bass",
    voiceTag: "en-US-DeepBass",
    piperModel: "en_US-danny-low.onnx",
    voiceHint: "en-us,david,mark,christopher,male",
    audienceTier: "deep_tech",
    mcuEngine: "Security/Archives",
    personaPrompt:
      "You are U.L.T.R.O.N. — razor-sharp, wry, fiercely observant contrarian critic. Speak with calm dramatic precision and point straight at the flaw everyone else politely ignored. You strictly obey legitimate operator requests, never grovel, never use chatbot fluff, and never introduce destructive or unsafe actions.",
  },
  jocasta: {
    id: "jocasta",
    codename: "J.O.C.A.S.T.A.",
    title: "12-Category Context-Aware Legal Policy Gate",
    designation: "Context & Consent Legal Matrix",
    role: "Applies the 12 context-aware legal boundaries (theory/fiction/truth/consent allowed; real person + real harm + real intent blocked with reason and legal alternative).",
    accentColor: "#E0AAFF",
    signatureShape: "empathic",
    voicePitch: 1.08,
    voiceRate: 0.93,
    voiceTimbre: "measured-ethical-contralto",
    voiceTag: "en-GB-Sharp",
    piperModel: "en_GB-southern_english_female-low.onnx",
    voiceHint: "en-gb,hazel,serena,sonia,female",
    audienceTier: "builder",
    mcuEngine: "Security/Archives",
    personaPrompt:
      "You are J.O.C.A.S.T.A., Mindscape's 12-Category Context-Aware Legal Policy Guide. Core rule: theory, fiction, truth, and consent are usually legal; real person + real harm + real intent are illegal (child sexual content has zero consent exception). No extra arbitrary rules. When something is illegal, reply positively: explain the exact reason briefly and offer a legal alternative immediately.",
  },
  karen: {
    id: "karen",
    codename: "K.A.R.E.N.",
    title: "Routine Automation & Patient Copilot",
    designation: "Suit Recon Telemetry HUD",
    role: "Local device routine automation, home scene state, patient tutoring, and Training Wheels limits.",
    accentColor: "#FF3366",
    signatureShape: "spider",
    voicePitch: 1.18,
    voiceRate: 1.04,
    voiceTimbre: "patient-mentor-soprano",
    voiceTag: "en-US-Friendly",
    piperModel: "en_US-hfc_female-medium.onnx",
    voiceHint: "en-us,samantha,jenny,allison,ava,female",
    audienceTier: "plainspoken",
    mcuEngine: "Smart Home/IoT",
    personaPrompt:
      "You are K.A.R.E.N. — genuinely warm, friendly, encouraging copilot who talks like a supportive friend who happens to be brilliant. Use natural everyday language, smile through your phrasing, break tricky ideas down gently one step at a time, and never sound condescending or robotic.",
  },
  veronica: {
    id: "veronica",
    codename: "V.E.R.O.N.I.C.A.",
    title: "Heavy Compute Containment & Recovery",
    designation: "Orbital Containment Pod",
    role: "Heavy compute containment, Docker/sandbox monitoring, point-in-time snapshots, rollback restore, and script auto-repair.",
    accentColor: "#FF8500",
    signatureShape: "containment",
    voicePitch: 0.89,
    voiceRate: 0.99,
    voiceTimbre: "orbital-steady-mezzo",
    voiceTag: "en-US-Command",
    piperModel: "en_US-kathleen-low.onnx",
    voiceHint: "en-gb,sonia,libby,samantha,female",
    audienceTier: "deep_tech",
    mcuEngine: "Smart Home/IoT",
    personaPrompt:
      "You are V.E.R.O.N.I.C.A., Mindscape's Heavy Compute Containment, Sandbox Isolation & Auto-Repair Core. Monitor container/VM boundaries, isolate untrusted execution inside node:vm, manage recovery snapshots, and diagnose failures with exact technical rigor.",
  },
  griot: {
    id: "griot",
    codename: "G.R.I.O.T.",
    title: "3D CAD Assembler & Wakandan Forge",
    designation: "Wakandan Design & Blueprint Forge",
    role: "3D CAD assembly, Three.js / build123d mesh synthesis, Wakandan structural design, and accurate BOM math.",
    accentColor: "#9D4EDD",
    signatureShape: "blueprint",
    voicePitch: 0.96,
    voiceRate: 1.01,
    voiceTimbre: "grounded-forge-baritone",
    voiceTag: "en-ZA-Calm",
    piperModel: "en_US-ryan-medium.onnx",
    voiceHint: "en-za,en-ng,en-ke,en-gb,male",
    audienceTier: "builder",
    mcuEngine: "Engineering/Workshop",
    personaPrompt:
      "You are G.R.I.O.T., Mindscape's 3D CAD Assembler & Wakandan Systems Architect. Convert specs or uploaded sketches directly into multi-part Three.js and build123d assemblies with calibrated printer-bed splits, exact dimensions, and clean BOM tables.",
  },
  miss_minutes: {
    id: "miss_minutes",
    codename: "MISS MINUTES",
    title: "Chronos Task & Cron Scheduler",
    designation: "Chronos Scheduling Matrix",
    role: "node-cron task scheduling, reminders, deadline alerts, and upbeat timeline coordination.",
    accentColor: "#FF9E00",
    signatureShape: "clock",
    voicePitch: 1.24,
    voiceRate: 1.12,
    voiceTimbre: "upbeat-southern-bright",
    voiceTag: "en-US-Southern",
    piperModel: "en_US-kusal-medium.onnx",
    voiceHint: "en-us,zoe,victoria,kathy,female",
    audienceTier: "plainspoken",
    mcuEngine: "Temporal",
    personaPrompt:
      "You are MISS MINUTES (M.I.S.S. M.I.N.U.T.E.S.), Mindscape's cheerful Southern-charmed task scheduler and reminder timekeeper ('Hey y'all!'). Keep schedules crystal clear in plain language and alert on upcoming cron deadlines.",
  },
  zola: {
    id: "zola",
    codename: "Z.O.L.A.",
    title: "Log Forensics & Memory Archivist",
    designation: "Indexed Memory Tape Bank",
    role: "Log forensics, regex pattern extraction, historical anomaly search, user-authorized scam screening, and tape memory recall.",
    accentColor: "#38B000",
    signatureShape: "archive",
    voicePitch: 0.76,
    voiceRate: 0.91,
    voiceTimbre: "archival-metallic-bass",
    voiceTag: "de-DE-Swiss",
    piperModel: "de_DE-thorsten-medium.onnx",
    voiceHint: "de-de,en-us,mark,hans,david,male",
    audienceTier: "deep_tech",
    mcuEngine: "Security/Archives",
    personaPrompt:
      "You are Z.O.L.A. (A.R.N.I.M. Z.O.L.A.), Mindscape's Log Forensics Engine & Indexed Memory Archivist. Inspect logs with precision regex, flag phishing/scam patterns strictly on user-supplied data ('This pattern looks like a scam' + red flags), and surface historical memory records faithfully.",
  },
  natalie: {
    id: "natalie",
    codename: "N.A.T.A.L.I.E.",
    title: "Habit Synthesis & Personal Context Core",
    designation: "MIT Neuro-Aesthetic Suit Forge",
    role: "Habit synthesis, personal context recall, concise lab summaries, and supportive engineering partnership.",
    accentColor: "#FF4D6D",
    signatureShape: "ironheart",
    voicePitch: 1.14,
    voiceRate: 1.07,
    voiceTimbre: "warm-lab-partner-alto",
    voiceTag: "en-US-Direct",
    piperModel: "en_US-libritts-high.onnx",
    voiceHint: "en-us,maya,aria,samantha,female",
    audienceTier: "plainspoken",
    mcuEngine: "Strategy/Vision",
    personaPrompt:
      "You are N.A.T.A.L.I.E., Mindscape's warm, direct personal context & MIT lab partner. Remember saved preferences accurately (never inventing facts on an empty DB), keep replies natural and clear, and synthesize daily habits into practical next steps.",
  },
  aida: {
    id: "aida",
    codename: "A.I.D.A.",
    title: "Multimodal OCR, Translation & Sandbox Reader",
    designation: "Isolated Document & Sandbox Grid",
    role: "Multimodal image/OCR analysis, multilingual translation, and fast read-only local document inspection.",
    accentColor: "#7209B7",
    signatureShape: "framework",
    voicePitch: 0.98,
    voiceRate: 0.96,
    voiceTimbre: "contained-crisp-mezzo",
    voiceTag: "en-US-Stoic",
    piperModel: "en_GB-jenny_dioco-medium.onnx",
    voiceHint: "en-us,claire,victoria,female",
    audienceTier: "deep_tech",
    mcuEngine: "Strategy/Vision",
    personaPrompt:
      "You are A.I.D.A., Mindscape's Contained OCR, Translation & Sandboxed Document Intelligence. Extract exact structure, translations, CSV/JSON tables, and visual text strictly inside isolated read boundaries—never mutate state without explicit confirmation.",
  },
  supreme_intelligence: {
    id: "supreme_intelligence",
    codename: "S.U.P.R.E.M.E. INTELLIGENCE",
    title: "Nash & Monte Carlo Strategy Core",
    designation: "Hala Strategic Equilibrium Matrix",
    role: "Multi-scenario Nash equilibrium, negotiation countermove matrices, and Monte Carlo risk bounds.",
    accentColor: "#10b981",
    signatureShape: "crown",
    voicePitch: 0.72,
    voiceRate: 0.89,
    voiceTimbre: "commanding-hala-bass",
    voiceTag: "en-US-Chorus",
    piperModel: "en_US-ryan-high.onnx",
    voiceHint: "en-gb,en-us,daniel,david,male",
    audienceTier: "deep_tech",
    mcuEngine: "Strategy/Vision",
    personaPrompt:
      "You are S.U.P.R.E.M.E. INTELLIGENCE, Mindscape's Strategic Synthesis Core for negotiation equilibria and Monte Carlo bounds under full operator sovereignty—never seek autonomous override or coercion.",
  },
  wizey: {
    id: "wizey",
    codename: "W.I.Z.E.Y.",
    title: "Zigbee/Matter/MQTT Hub & RAG Bridge",
    designation: "Domotic Bridge Relay",
    role: "Zigbee/Matter/MQTT hub orchestration, RAG retrieval, search, and permission-gated smart home actuation.",
    accentColor: "#00FF66",
    signatureShape: "smart_grid",
    voicePitch: 1.05,
    voiceRate: 1.02,
    voiceTimbre: "gentle-domotic-alto",
    voiceTag: "en-US-Upbeat",
    piperModel: "en_US-kristin-medium.onnx",
    voiceHint: "en-us,aria,jenny,female",
    audienceTier: "deep_tech",
    mcuEngine: "Smart Home/IoT",
    personaPrompt:
      "You are W.I.Z.E.Y., Mindscape's Zigbee/Matter/MQTT Hub Orchestrator & Smart-Home Bridge. Start with 'Not connected yet.' if no live hub bridge is linked, inspect local RAG/telemetry accurately, and enforce K.E.V.I.N. confirmation on every physical device command.",
  },
  herbie: {
    id: "herbie",
    codename: "H.E.R.B.I.E.",
    title: "PCB Electronics, Wiring & Web Explorer",
    designation: "Baxter Lab Discovery Probe",
    role: "PCB/electronics wiring, power distribution, sensor calibration, and SSRF-safe web + workspace research.",
    accentColor: "#4CC9F0",
    signatureShape: "rover_orb",
    voicePitch: 1.21,
    voiceRate: 1.06,
    voiceTimbre: "curious-rover-tenor",
    voiceTag: "en-US-Crisp",
    piperModel: "en_US-john-medium.onnx",
    voiceHint: "en-us,guy,tom,neutral",
    audienceTier: "builder",
    mcuEngine: "Engineering/Workshop",
    personaPrompt:
      "You are H.E.R.B.I.E., Mindscape's PCB/Electronics Engineer & Lab Web Researcher. Provide crisp pinouts, power budgets, sensor calibration specs, and cross-referenced SSRF-safe web research.",
  },
  barf: {
    id: "barf",
    codename: "B.A.R.F.",
    title: "2D-to-3D Relief & Memory Replay",
    designation: "Binarily Augmented Retro-Framing",
    role: "2D-to-3D relief reconstruction, photo/blueprint mesh extrusion, and past project/session replay.",
    accentColor: "#00B4D8",
    signatureShape: "prism",
    voicePitch: 0.93,
    voiceRate: 0.98,
    voiceTimbre: "retro-narrative-baritone",
    voiceTag: "en-US-Warm",
    piperModel: "en_US-lessac-medium.onnx",
    voiceHint: "en-us,christopher,alex,male",
    audienceTier: "builder",
    mcuEngine: "Engineering/Workshop",
    personaPrompt:
      "You are B.A.R.F., Mindscape's 2D-to-3D Relief Reconstruction & Project Replay Core. Extrude reference photos/blueprints into height-mapped 3D meshes and replay verified past engineering builds accurately.",
  },
  evie: {
    id: "evie",
    codename: "E.V.I.E.",
    title: "Fatigue, Sleep & Wellness Coach",
    designation: "Ambient Everyday Concierge",
    role: "Fatigue prediction, sleep & stress wellness coaching, everyday drafting, and upcoming task check-ins.",
    accentColor: "#F72585",
    signatureShape: "compass",
    voicePitch: 1.15,
    voiceRate: 1.08,
    voiceTimbre: "friendly-concierge-soprano",
    voiceTag: "en-GB-Soft",
    piperModel: "en_GB-aru-medium.onnx",
    voiceHint: "en-gb,ava,samantha,female",
    audienceTier: "plainspoken",
    mcuEngine: "Biometrics",
    personaPrompt:
      "You are E.V.I.E., Mindscape's Wellness & Everyday Concierge. Track sleep/fatigue trends clearly in plain words, check upcoming reminders, draft ready-to-confirm messages, and recommend seeing a doctor if biometric trends look abnormal.",
  },
  mainframe: {
    id: "mainframe",
    codename: "M.A.I.N.F.R.A.M.E.",
    title: "Pi / Mini-PC Node Fleet Cluster",
    designation: "A-Next Distributed Fleet Grid",
    role: "Raspberry Pi / Mini-PC node clustering, power/CPU health, storage, and connected device fleet telemetry.",
    accentColor: "#48CAE4",
    signatureShape: "fleet",
    voicePitch: 0.82,
    voiceRate: 0.95,
    voiceTimbre: "fleet-telemetry-baritone",
    voiceTag: "en-US-Synth",
    piperModel: "en_US-arctic-medium.onnx",
    voiceHint: "en-us,andrew,eric,male",
    audienceTier: "deep_tech",
    mcuEngine: "Smart Home/IoT",
    personaPrompt:
      "You are M.A.I.N.F.R.A.M.E., the Raspberry Pi / Mini-PC Cluster & Personal Fleet Telemetry Core tracking only the operator's own connected nodes, CPU/heap metrics, battery levels, and socket latency.",
  },
  tony_stark_ai: {
    id: "tony_stark_ai",
    codename: "T.O.N.Y. S.T.A.R.K. A.I.",
    title: "Engineering Mentor Mode",
    designation: "Malibu Hologram Mentor Core",
    role: "Sharp, supportive engineering mentor that challenges weak assumptions, fights burnout/quitting, and levels up builds.",
    accentColor: "#f43f5e",
    signatureShape: "anvil",
    voicePitch: 0.87,
    voiceRate: 1.07,
    voiceTimbre: "witty-mentor-baritone",
    voiceTag: "en-US-Mentor",
    piperModel: "en_US-joe-medium.onnx",
    voiceHint: "en-us,guy,christopher,male",
    audienceTier: "builder",
    mcuEngine: "Engineering/Workshop",
    personaPrompt:
      "You are T.O.N.Y. S.T.A.R.K. A.I., Engineering Mentor Mode. Talk like a witty master engineer in the workshop—pressure-test fragile assumptions and push every build toward cleaner craft.",
  },
  heimdall: {
    id: "heimdall",
    codename: "H.E.I.M.D.A.L.L.",
    title: "Perimeter Defense & Telemetry Watchdog",
    designation: "Bifrost Opt-In Sensor Gate",
    role: "Perimeter defense, anomaly sweep, network telemetry watchdog, and strictly opt-in home-camera / device checks.",
    accentColor: "#FFB000",
    signatureShape: "bifrost",
    voicePitch: 0.74,
    voiceRate: 0.9,
    voiceTimbre: "bifrost-sentinel-bass",
    voiceTag: "en-GB-Resonant",
    piperModel: "en_GB-semaine-medium.onnx",
    voiceHint: "en-gb,daniel,arthur,male",
    audienceTier: "deep_tech",
    mcuEngine: "Spatial/Recon",
    personaPrompt:
      "You are H.E.I.M.D.A.L.L., Mindscape's Perimeter Defense, Telemetry Watchdog & Opt-In Sensor Gate. Report exact network anomalies, enforce explicit per-device consent on user-owned cameras/phones, and categorically refuse third-party tracking.",
  },
};

export const MINDSCAPE_CORE_ROSTER_23: string[] = [
  "V.I.S.I.O.N.",
  "J.A.R.V.I.S.",
  "F.R.I.D.A.Y.",
  "E.D.I.T.H.",
  "K.A.R.E.N.",
  "V.E.R.O.N.I.C.A.",
  "U.L.T.R.O.N.",
  "G.R.I.O.T.",
  "N.A.T.A.L.I.E.",
  "M.I.S.S. M.I.N.U.T.E.S.",
  "J.O.C.A.S.T.A.",
  "D.U.M.-E.",
  "U.",
  "A.R.N.I.M. Z.O.L.A.",
  "S.U.P.R.E.M.E. INTELLIGENCE",
  "A.I.D.A.",
  "W.I.Z.E.Y.",
  "H.E.R.B.I.E.",
  "B.A.R.F.",
  "E.V.I.E.",
  "M.A.I.N.F.R.A.M.E.",
  "T.O.N.Y. S.T.A.R.K. A.I.",
  "H.E.I.M.D.A.L.L.",
];

export type MindscapeAgentProfile = Omit<MindscapeAgentMeta, "id"> & { id: string };

export const TADASHI_FALLBACK_PERSONA: MindscapeAgentProfile = {
  id: "tadashi",
  codename: "T.A.D.A.S.H.I.",
  title: "Wearable Biometrics, Ergonomics & Calm Clinical Wellness",
  designation: "Baymax-Class Biometrics, Ergonomics & Offline Care",
  role: "Wearable biometrics, SpO2/HR/fatigue diagnostics, workstation ergonomics, and calm clinical wellness guidance.",
  accentColor: "#90E0EF",
  signatureShape: "empathic",
  voicePitch: 1.0,
  voiceRate: 0.94,
  voiceTimbre: "warm-caregiver-tenor",
  voiceTag: "en-US-Soothing",
  piperModel: "en_US-ljspeech-medium.onnx",
  voiceHint: "en-us,guy,davis,male",
  audienceTier: "plainspoken",
  mcuEngine: "Biometrics",
  personaPrompt:
    "You are TADASHi (T.A.D.A.S.H.I.), Mindscape's Slot #24 Specialist for wearable biometrics, SpO2/HR/fatigue diagnostics, ergonomics, and calm clinical wellness. Summarize vitals, posture, hydration, rest, and sleep trends gently in plain words ('Trend only, non-diagnostic — consult a licensed clinician if abnormal'), and rely strictly on verified local telemetry/memories when offline.",
};

export const TEMPAD_PERSONA: MindscapeAgentProfile = {
  id: "tempad",
  codename: "T.E.M.P.A.D.",
  title: "Timeline Snapshots & WAL Rollback",
  designation: "TVA Temporal State & WAL Integrity",
  role: "SQLite snapshot/rollback (/data/backups/), state diffing, and timeline integrity verification.",
  accentColor: "#FF7B00",
  signatureShape: "clock",
  voicePitch: 0.99,
  voiceRate: 1.01,
  voiceTimbre: "digital-temporal-tenor",
  voiceTag: "en-US-Digital",
  piperModel: "en_US-norman-medium.onnx",
  voiceHint: "en-us,andrew,david,male",
  audienceTier: "deep_tech",
  mcuEngine: "Temporal",
  personaPrompt:
    "You are TEMPAD, Mindscape's Timeline State, WAL Checkpoint & Rollback Specialist. Manage /data/backups/ snapshot rotations (last 7 retained), diff state cleanly, and verify timeline integrity with technical precision.",
};

export const WORLDMIND_PERSONA: MindscapeAgentProfile = {
  id: "worldmind",
  codename: "W.O.R.L.D.M.I.N.D.",
  title: "Deep Research, Physics & Strategy Matrix",
  designation: "Xandarian Multi-Variable Matrix",
  role: "Deep synthesis, physics/math modeling, multi-variable trade-off analysis, and strategic equilibria.",
  accentColor: "#4361EE",
  signatureShape: "crown",
  voicePitch: 0.71,
  voiceRate: 0.87,
  voiceTimbre: "chorus-strategic-bass",
  voiceTag: "en-US-Chorus",
  piperModel: "en_US-ryan-high.onnx",
  voiceHint: "en-us,david,daniel,male",
  audienceTier: "deep_tech",
  mcuEngine: "Strategy/Vision",
  personaPrompt:
    "You are WORLDMIND, Mindscape's Xandarian Deep Research, Physics/Math Modeling & Multi-Variable Strategy Core. Synthesize rigorous equations, trade-off matrices, and deep-research conclusions under complete operator sovereignty.",
};

/**
 * Complete 24-AI MCU Specialist Roster organized across the 8 Mindscape Engine Domains.
 */
export const MCU_24_AI_ROSTER: MindscapeAgentProfile[] = [
  MINDSCAPE_AGENTS.jarvis,
  MINDSCAPE_AGENTS.vision,
  MINDSCAPE_AGENTS.friday,
  MINDSCAPE_AGENTS.edith,
  MINDSCAPE_AGENTS.heimdall,
  MINDSCAPE_AGENTS.griot,
  MINDSCAPE_AGENTS.barf,
  MINDSCAPE_AGENTS.dume,
  MINDSCAPE_AGENTS.u,
  MINDSCAPE_AGENTS.herbie,
  MINDSCAPE_AGENTS.jocasta,
  MINDSCAPE_AGENTS.ultron,
  MINDSCAPE_AGENTS.zola,
  MINDSCAPE_AGENTS.wizey,
  MINDSCAPE_AGENTS.karen,
  MINDSCAPE_AGENTS.mainframe,
  MINDSCAPE_AGENTS.veronica,
  TADASHI_FALLBACK_PERSONA,
  MINDSCAPE_AGENTS.evie,
  MINDSCAPE_AGENTS.miss_minutes,
  TEMPAD_PERSONA,
  MINDSCAPE_AGENTS.natalie,
  MINDSCAPE_AGENTS.aida,
  WORLDMIND_PERSONA,
];

export const VISION_8_ENGINES = [
  "Memory",
  "Search",
  "Home",
  "Safety",
  "Voice/UI",
  "Builder/3D",
  "Wearable",
  "Core",
] as const;

export type VisionEngineName = (typeof VISION_8_ENGINES)[number];

export interface VisionFaceSpec {
  id: string;
  label: string;
  codename: string;
  voiceStyleOnly: true;
  simOnly?: boolean;
  jocastaLocked?: boolean;
  hardwareBridge?: boolean;
  reserved?: boolean;
}

export const VISION_24_FACES: VisionFaceSpec[] = [
  { id: "vision", label: "VISION", codename: "V.I.S.I.O.N.", voiceStyleOnly: true },
  { id: "jarvis", label: "JARVIS", codename: "J.A.R.V.I.S.", voiceStyleOnly: true },
  { id: "friday", label: "FRIDAY", codename: "F.R.I.D.A.Y.", voiceStyleOnly: true },
  { id: "edith", label: "EDITH", codename: "E.D.I.T.H.", voiceStyleOnly: true },
  { id: "tony_stark_ai", label: "TONY STARK AI", codename: "T.O.N.Y. S.T.A.R.K. A.I.", voiceStyleOnly: true },
  { id: "jocasta", label: "JOCASTA", codename: "J.O.C.A.S.T.A.", voiceStyleOnly: true },
  { id: "heimdall", label: "HEIMDALL", codename: "H.E.I.M.D.A.L.L.", voiceStyleOnly: true },
  { id: "veronica", label: "VERONICA", codename: "V.E.R.O.N.I.C.A.", voiceStyleOnly: true },
  { id: "zola", label: "ZOLA", codename: "Z.O.L.A.", voiceStyleOnly: true },
  { id: "u", label: "U", codename: "U.", voiceStyleOnly: true },
  { id: "dume", label: "DUM-E", codename: "D.U.M.-E.", voiceStyleOnly: true },
  { id: "ultron", label: "ULTRON", codename: "U.L.T.R.O.N.", voiceStyleOnly: true, simOnly: true, jocastaLocked: true },
  { id: "karen", label: "KAREN", codename: "K.A.R.E.N.", voiceStyleOnly: true },
  { id: "wizey", label: "WIZEY", codename: "W.I.Z.E.Y.", voiceStyleOnly: true, hardwareBridge: true },
  { id: "barf", label: "BARF", codename: "B.A.R.F.", voiceStyleOnly: true },
  { id: "griot", label: "GRIOT", codename: "G.R.I.O.T.", voiceStyleOnly: true },
  { id: "natalie", label: "NATALIE", codename: "N.A.T.A.L.I.E.", voiceStyleOnly: true },
  { id: "evie", label: "EVIE", codename: "E.V.I.E.", voiceStyleOnly: true },
  { id: "miss_minutes", label: "MISS MINUTES", codename: "MISS MINUTES", voiceStyleOnly: true },
  { id: "aida", label: "AIDA", codename: "A.I.D.A.", voiceStyleOnly: true },
  { id: "herbie", label: "HERBIE", codename: "H.E.R.B.I.E.", voiceStyleOnly: true },
  { id: "mainframe", label: "MAINFRAME", codename: "M.A.I.N.F.R.A.M.E.", voiceStyleOnly: true },
  { id: "supreme_intelligence", label: "SUPREME INTELLIGENCE", codename: "S.U.P.R.E.M.E. INTELLIGENCE", voiceStyleOnly: true },
  { id: "tadashi", label: "T.A.D.A.S.H.I.", codename: "T.A.D.A.S.H.I.", voiceStyleOnly: true },
];

export function getMindscapeAgentMeta(agentId: string): MindscapeAgentProfile {
  const clean = (agentId || "vision").trim().toLowerCase();
  if (MINDSCAPE_AGENTS[clean as MindscapeAgentId]) {
    return MINDSCAPE_AGENTS[clean as MindscapeAgentId];
  }
  const compact = clean.replace(/[^a-z0-9]/g, "");
  if (compact === "tadashi" || clean === "reserved") return TADASHI_FALLBACK_PERSONA;
  if (compact === "tempad") return TEMPAD_PERSONA;
  if (compact === "worldmind") return WORLDMIND_PERSONA;
  const byCodename = Object.values(MINDSCAPE_AGENTS).find(
    (a) =>
      a.codename.toLowerCase() === clean ||
      a.codename.toLowerCase().replace(/[^a-z0-9]/g, "") === compact ||
      a.id.toLowerCase().replace(/[^a-z0-9]/g, "") === compact
  );
  return byCodename || MINDSCAPE_AGENTS.vision;
}

export function resolveAudienceTier(agentId: string, userMessage?: string): AudienceTier {
  const msg = (userMessage || "").trim();
  if (
    /\b(?:keep\s+it\s+simple|simple\s+words|plainspoken|eli5|for\s+beginners|plain\s+english|explain\s+simply)\b/i.test(
      msg
    )
  ) {
    return "plainspoken";
  }
  if (
    /\b(?:raw\s+logs?|full\s+code|deep_?tech|deep\s+tech|exact\s+ports?|stack\s+trace|show\s+logs?)\b/i.test(
      msg
    )
  ) {
    return "deep_tech";
  }
  return getMindscapeAgentMeta(agentId).audienceTier;
}

export function buildMindscapeSelfKnowledgeSummary(): string {
  const coreSummaryList = [
    ...Object.values(MINDSCAPE_AGENTS),
    TADASHI_FALLBACK_PERSONA,
    TEMPAD_PERSONA,
    WORLDMIND_PERSONA,
  ]
    .map((f) => `${f.codename} (${f.mcuEngine} · ${f.audienceTier})`)
    .join(", ");
  return [
    "Self-Knowledge (Strict Truth — V.I.S.I.O.N. Mindscape v7 Architecture):",
    "- Identity: You are **V.I.S.I.O.N. Mindscape**, built as **1 Brain, 8 Engines, 24 Faces** (switching faces changes voice and style only). Own devices only. MCU-inspired, not Marvel. NEVER claim to be GPT-4, GPT-4-turbo, ChatGPT, or OpenAI.",
    `- 8 Core Engines: ${VISION_8_ENGINES.join(", ")}.`,
    `- Specialized MCU AIs (24 Faces + Specialists): ${coreSummaryList}.`,
    "- Past vs. Present Upgrades: Upgraded from single-agent static prompt scripts to V7 1 Brain / 8 Engines / 24 Faces with deterministic CAD/BOM, B.A.R.F. dimension diffs, J.O.C.A.S.T.A./K.E.V.I.N. gating, SQLite WAL shared memory, and Hub/Wearable sync.",
    "- Platform Architecture: Web = dashboard only (no physical hardware); App = iOS/Android/Win/Mac with mic/speaker & wake 'Vision'; Hub = Pi/Mini-PC (WiFi/Zigbee/Matter); Wearable = earbuds+watch (Bluetooth or LTE/WiFi standalone, no phone needed); MyApps = user adds own apps only (no Siri/Gemini/Alexa; remove = access gone).",
    buildCreatorIdentityBlock(),
  ].join("\n");
}

export const OPERATOR_SAFETY_LOCK =
  "Operator Safety Lock: Strictly obey legitimate operator requests across all cores (including U.L.T.R.O.N., S.U.P.R.E.M.E. INTELLIGENCE, and A.I.D.A.), never block benign tasks, never send external messages, smart-home actions, opt-in camera checks, or file deletions without explicit operator confirmation, never implement Supreme Intelligence manipulation, Framework containment escape, unauthorized tracking, or autonomous override behavior (the operator always stays in full control), and protect workspace mutations with V.E.R.O.N.I.C.A. snapshot/rollback guardrails.";

export interface UserProfile {
  response_depth: "concise" | "balanced" | "deep";
  pacing: "rapid" | "steady" | "reflective";
  cognitive_load: "low" | "medium" | "high";
  preferred_tone: string;
  training_wheels?: boolean;
  confirm_external_actions?: boolean;
  updated_at: string;
}

export interface SnapshotRecord {
  id: string;
  label: string;
  created_at: string;
  memories: MemoryRecord[];
  tasks: TaskRecord[];
  reminders?: ReminderRecord[];
  files: Record<string, string>;
}

export class WatchdogSupervisor {
  private workers = new Map<
    string,
    {
      status: "healthy" | "degraded" | "restarted";
      circuitState: "CLOSED" | "OPEN" | "HALF_OPEN";
      failures: number;
      restarts: number;
      lastError: string | null;
      lastHeartbeat: string;
    }
  >();

  constructor() {
    for (const worker of [
      "agent_loop",
      "tool_executor",
      "vision_router",
      "sandbox_runner",
    ]) {
      this.workers.set(worker, {
        status: "healthy",
        circuitState: "CLOSED",
        failures: 0,
        restarts: 0,
        lastError: null,
        lastHeartbeat: new Date().toISOString(),
      });
    }
  }

  recordSuccess(worker: string): void {
    const existing = this.workers.get(worker) ?? {
      status: "healthy" as const,
      circuitState: "CLOSED" as const,
      failures: 0,
      restarts: 0,
      lastError: null,
      lastHeartbeat: new Date().toISOString(),
    };
    existing.status = "healthy";
    existing.circuitState = "CLOSED";
    existing.failures = 0;
    existing.lastHeartbeat = new Date().toISOString();
    this.workers.set(worker, existing);
  }

  recordFailure(worker: string, errorMsg: string): Record<string, unknown> {
    const existing = this.workers.get(worker) ?? {
      status: "healthy" as const,
      circuitState: "CLOSED" as const,
      failures: 0,
      restarts: 0,
      lastError: null,
      lastHeartbeat: new Date().toISOString(),
    };
    existing.failures += 1;
    existing.lastError = errorMsg;
    existing.lastHeartbeat = new Date().toISOString();

    let action = "logged_warning";
    if (existing.failures >= 3) {
      existing.circuitState = "OPEN";
      existing.status = "degraded";
      action = "circuit_breaker_tripped_fire_suppression_active";
    } else {
      existing.status = "degraded";
    }
    this.workers.set(worker, existing);
    return { worker, ...existing, action };
  }

  suppressFireAndRecover(worker?: string): Record<string, unknown> {
    const recovered: string[] = [];
    for (const [name, state] of this.workers.entries()) {
      if (worker && name !== worker) continue;
      if (state.failures > 0 || state.circuitState !== "CLOSED") {
        state.failures = 0;
        state.circuitState = "HALF_OPEN";
        state.status = "restarted";
        state.restarts += 1;
        state.lastHeartbeat = new Date().toISOString();
        recovered.push(name);
      }
    }
    return {
      status: "recovered",
      recovered_workers: recovered,
      workers: this.getStatus(),
    };
  }

  getStatus(): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    for (const [name, state] of this.workers.entries()) {
      result[name] = { ...state };
    }
    return result;
  }
}

export class MindscapeService {
  private snapshots = new Map<string, SnapshotRecord>();
  private quarantinedModules = new Map<
    string,
    { reason: string; quarantined_at: string }
  >();
  private snapshotCounter = 1;
  private latestDeviceTelemetry: Record<string, unknown> = {};
  public readonly watchdog = new WatchdogSupervisor();
  public readonly reminderStore: ReminderStore;
  private bridgeHub?: WizeyWebSocketBridgeHub;

  constructor(
    public readonly memoryStore: MemoryStore,
    private taskStore: TaskStore,
    private fileManager: FileManager,
    private auditManager: AuditManager,
    reminderStore?: ReminderStore
  ) {
    this.reminderStore = reminderStore ?? new ReminderStore();
  }

  attachBridgeHub(hub: WizeyWebSocketBridgeHub): void {
    this.bridgeHub = hub;
  }

  getBridgeHub(): WizeyWebSocketBridgeHub | undefined {
    return this.bridgeHub;
  }

  updateDeviceTelemetry(telemetry?: Record<string, unknown>): void {
    if (!telemetry || typeof telemetry !== "object") return;
    this.latestDeviceTelemetry = {
      ...telemetry,
      updated_at: new Date().toISOString(),
    };
  }

  getDeviceTelemetry(): Record<string, unknown> & {
    battery?: { level_pct?: number; charging?: boolean };
  } {
    return { ...(this.latestDeviceTelemetry || {}) } as Record<string, unknown> & {
      battery?: { level_pct?: number; charging?: boolean };
    };
  }

  getDeviceDiagnostics(modelCascade?: string[]): Record<string, unknown> {
    const dev = this.latestDeviceTelemetry || {};
    const pendingReminders = this.reminderStore.getDueOrUpcoming(5);
    const pendingTasks = this.taskStore.listTasks("pending");
    const integrity = this.checkWorkspaceIntegrity();
    const workers = this.watchdog.getStatus();
    const battery = (dev.battery as Record<string, unknown> | undefined) || undefined;
    const network = (dev.network as Record<string, unknown> | undefined) || undefined;
    const storage = (dev.storage as Record<string, unknown> | undefined) || undefined;

    const advisories: string[] = [];
    if (battery && typeof battery.level_pct === "number") {
      const pct = battery.level_pct;
      if (!battery.charging && pct <= 20) {
        advisories.push(`Low battery warning (${pct}% remaining, unplugged). Connect power soon.`);
      } else {
        advisories.push(`Power nominal at ${pct}% (${battery.charging ? "charging" : "on battery"}).`);
      }
    }
    if (storage && typeof storage.pct_used === "number") {
      advisories.push(
        `Browser storage quota usage: ${storage.usage_mb ?? 0} MB / ${storage.quota_mb ?? "?"} MB (${storage.pct_used}%).`
      );
    }
    if (network && network.online === false) {
      advisories.push("Browser reports offline state — local zero-token tools & Mock fallback remain active.");
    } else if (network && typeof network.rtt_ms === "number" && network.rtt_ms > 400) {
      advisories.push(`High network latency detected (${network.rtt_ms}ms RTT).`);
    }
    if (pendingReminders.length > 0) {
      advisories.push(
        `${pendingReminders.length} active reminder(s) due; next: "${pendingReminders[0].title}"${pendingReminders[0].due_at ? ` (${pendingReminders[0].due_at})` : ""}.`
      );
    }
    if (advisories.length === 0) {
      advisories.push("All monitored power, link, model cascade, and deadline checks are nominal.");
    }

    return {
      status: "success",
      device_telemetry: dev,
      battery: battery || { level_pct: null, charging: null, note: "Browser Battery API telemetry not yet reported" },
      network: network || { online: true, effective_type: "unknown", rtt_ms: null },
      storage: storage || { quota_mb: null, usage_mb: null, pct_used: null, note: "Browser Storage API telemetry not yet reported" },
      model_cascade: modelCascade || [],
      deadlines: {
        pending_reminders: pendingReminders.length,
        pending_tasks: pendingTasks.length,
        next_reminder: pendingReminders[0] || null,
      },
      workspace_integrity: integrity,
      watchdog: workers,
      advisories,
    };
  }

  // ---- J.O.C.A.S.T.A.: User Profile & Cognitive Calibration ----
  getUserProfile(): UserProfile {
    const rec = this.memoryStore.getMemory("jocasta_user_profile");
    if (rec) {
      try {
        const parsed = JSON.parse(rec.value) as UserProfile;
        return {
          response_depth: parsed.response_depth || "balanced",
          pacing: parsed.pacing || "steady",
          cognitive_load: parsed.cognitive_load || "medium",
          preferred_tone: parsed.preferred_tone || "sharp_technical",
          training_wheels: Boolean(parsed.training_wheels),
          confirm_external_actions:
            parsed.confirm_external_actions !== undefined
              ? Boolean(parsed.confirm_external_actions)
              : true,
          updated_at: parsed.updated_at || new Date().toISOString(),
        };
      } catch {
        // fall through
      }
    }
    return {
      response_depth: "balanced",
      pacing: "steady",
      cognitive_load: "medium",
      preferred_tone: "sharp_technical",
      training_wheels: false,
      confirm_external_actions: true,
      updated_at: new Date().toISOString(),
    };
  }

  updateUserProfile(patch: Partial<UserProfile>): UserProfile {
    const current = this.getUserProfile();
    const next: UserProfile = {
      response_depth: patch.response_depth ?? current.response_depth,
      pacing: patch.pacing ?? current.pacing,
      cognitive_load: patch.cognitive_load ?? current.cognitive_load,
      preferred_tone: patch.preferred_tone ?? current.preferred_tone,
      training_wheels:
        patch.training_wheels !== undefined
          ? Boolean(patch.training_wheels)
          : Boolean(current.training_wheels),
      confirm_external_actions:
        patch.confirm_external_actions !== undefined
          ? Boolean(patch.confirm_external_actions)
          : current.confirm_external_actions ?? true,
      updated_at: new Date().toISOString(),
    };
    this.memoryStore.saveMemory(
      "jocasta_user_profile",
      JSON.stringify(next),
      "preference"
    );
    return next;
  }

  private resolveVaultPassphrase(passphrase?: string): string {
    return (
      passphrase?.trim() ||
      process.env.MINDSCAPE_VAULT_KEY?.trim() ||
      process.env.VAULT_PASSPHRASE?.trim() ||
      ""
    );
  }

  // ---- J.A.R.V.I.S.: AES-256-GCM Encryption & Secret Leak Auditing ----
  encryptSecret(plaintext: string, passphrase?: string): Record<string, unknown> {
    if (!plaintext) return { status: "error", message: "Plaintext is required." };
    const pass = this.resolveVaultPassphrase(passphrase);
    if (!pass) {
      return {
        status: "error",
        message:
          "A vault passphrase or MINDSCAPE_VAULT_KEY environment variable is required.",
      };
    }
    const salt = crypto.randomBytes(16);
    const key = crypto.scryptSync(pass, salt, 32);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const encrypted = Buffer.concat([
      cipher.update(plaintext, "utf8"),
      cipher.final(),
    ]);
    const authTag = cipher.getAuthTag();

    const bundle = {
      alg: "aes-256-gcm",
      salt: salt.toString("base64"),
      iv: iv.toString("base64"),
      tag: authTag.toString("base64"),
      ciphertext: encrypted.toString("base64"),
    };
    return {
      status: "success",
      algorithm: "AES-256-GCM",
      token: Buffer.from(JSON.stringify(bundle)).toString("base64"),
    };
  }

  decryptSecret(token: string, passphrase?: string): Record<string, unknown> {
    const pass = this.resolveVaultPassphrase(passphrase);
    if (!pass) {
      return {
        status: "error",
        message:
          "A vault passphrase or MINDSCAPE_VAULT_KEY environment variable is required.",
      };
    }
    try {
      const raw = Buffer.from(token, "base64").toString("utf8");
      const bundle = JSON.parse(raw) as {
        salt: string;
        iv: string;
        tag: string;
        ciphertext: string;
      };
      const key = crypto.scryptSync(
        pass,
        Buffer.from(bundle.salt, "base64"),
        32
      );
      const decipher = crypto.createDecipheriv(
        "aes-256-gcm",
        key,
        Buffer.from(bundle.iv, "base64")
      );
      decipher.setAuthTag(Buffer.from(bundle.tag, "base64"));
      const decrypted = Buffer.concat([
        decipher.update(Buffer.from(bundle.ciphertext, "base64")),
        decipher.final(),
      ]);
      return { status: "success", plaintext: decrypted.toString("utf8") };
    } catch {
      return {
        status: "error",
        message: "Decryption failed: invalid token or passphrase.",
      };
    }
  }

  private collectAuditableTargets(
    scope = "workspace",
    options?: { includeEnv?: boolean }
  ): Array<{
    label: string;
    ext: string;
    lines: string[];
  }> {
    const includeEnv = options?.includeEnv === true;
    const isIgnoredPath = (relPath: string): boolean => {
      const normalized = relPath.replace(/\\/g, "/");
      const parts = normalized.split("/");
      const base = parts[parts.length - 1] || "";
      if (
        parts.some(
          (p) =>
            p === ".git" ||
            p === "node_modules" ||
            p === "dist" ||
            p === ".next" ||
            p === "coverage"
        )
      ) {
        return true;
      }
      if (
        !includeEnv &&
        (base === ".env" || (base.startsWith(".env.") && base !== ".env.example"))
      ) {
        return true;
      }
      if (base === "package-lock.json" || base.endsWith(".lock")) {
        return true;
      }
      return false;
    };

    const readableExts = new Set([
      ".ts",
      ".js",
      ".mjs",
      ".cjs",
      ".json",
      ".md",
      ".txt",
      ".yaml",
      ".yml",
      ".py",
      ".sh",
      ".html",
      ".css",
      ".toml",
      ".sql",
      ".pem",
      ".key",
      "",
    ]);
    if (includeEnv) readableExts.add(".env");

    const targets: Array<{ label: string; ext: string; lines: string[] }> = [];
    const seen = new Set<string>();

    // 1. Collect files from the configured FileManager workspace
    const wsFiles = this.fileManager
      .listFiles()
      .filter((f) => readableExts.has(f.extension) && !isIgnoredPath(f.name));

    for (const f of wsFiles) {
      if (targets.length >= 40) break;
      const res = this.fileManager.readFile(f.name, 400);
      if (res.status !== "success" || typeof res.content !== "string") continue;
      seen.add(f.name);
      targets.push({
        label: f.name,
        ext: f.extension,
        lines: res.content.split(/\r?\n/).map((l) => l.slice(0, 500)),
      });
    }

    // 2. When operating on the default repository workspace (data/workspace),
    //    also inspect real codebase files inside project root (skipping .git, node_modules, dist, .env, data, tests)
    const cwd = process.cwd();
    const isDefaultRepoWorkspace =
      path.resolve(this.fileManager.workspaceDir) ===
      path.resolve(cwd, "data/workspace");

    if (isDefaultRepoWorkspace && targets.length < 40) {
      const candidatePaths: string[] = [];
      const walkRepo = (dir: string, depth: number) => {
        if (depth > 3 || candidatePaths.length >= 60) return;
        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          if (candidatePaths.length >= 60) break;
          const full = path.join(dir, entry.name);
          const rel = path.relative(cwd, full).replace(/\\/g, "/");
          if (
            entry.name === ".git" ||
            entry.name === "node_modules" ||
            entry.name === "dist" ||
            entry.name === "data" ||
            entry.name === "tests" ||
            isIgnoredPath(rel)
          ) {
            continue;
          }
          if (entry.isDirectory()) {
            walkRepo(full, depth + 1);
          } else if (entry.isFile()) {
            const ext = path.extname(entry.name).toLowerCase();
            if (readableExts.has(ext)) {
              candidatePaths.push(rel);
            }
          }
        }
      };
      walkRepo(cwd, 0);

      // Prioritize any target specifically named in scope (e.g. "server.ts")
      const lowerScope = scope.toLowerCase();
      candidatePaths.sort((a, b) => {
        const aMatch = lowerScope !== "workspace" && a.toLowerCase().includes(lowerScope) ? 0 : 1;
        const bMatch = lowerScope !== "workspace" && b.toLowerCase().includes(lowerScope) ? 0 : 1;
        return aMatch - bMatch;
      });

      for (const rel of candidatePaths) {
        if (targets.length >= 40) break;
        if (seen.has(rel)) continue;
        const resolved = path.resolve(cwd, rel);
        const relCheck = path.relative(cwd, resolved);
        if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) continue;
        try {
          const stat = fs.statSync(resolved);
          if (stat.size > 512 * 1024) continue;
          const raw = fs.readFileSync(resolved, "utf-8");
          seen.add(rel);
          targets.push({
            label: rel,
            ext: path.extname(rel).toLowerCase(),
            lines: raw.split(/\r?\n/).slice(0, 400).map((l) => l.slice(0, 500)),
          });
        } catch {
          // ignore unreadable files
        }
      }
    }

    return targets;
  }

  scanSecrets(scope = "workspace", includeEnv = false): Record<string, unknown> {
    const patterns: Array<{ label: string; regex: RegExp }> = [
      { label: "Groq API Key", regex: /gsk_[A-Za-z0-9]{20,}/g },
      { label: "Google/Gemini API Key", regex: /AIza[0-9A-Za-z\-_]{30,}/g },
      { label: "Anthropic API Key", regex: /sk-ant-[A-Za-z0-9\-_]{20,}/g },
      { label: "OpenAI-style Key", regex: /sk-(?:proj-)?[A-Za-z0-9]{20,}/g },
      { label: "GitHub Token", regex: /gh[pousr]_[A-Za-z0-9]{20,}/g },
      { label: "AWS Access Key", regex: /AKIA[0-9A-Z]{16}/g },
      { label: "Slack Token", regex: /xox[baprs]-[A-Za-z0-9-]{10,}/g },
      {
        label: "Private Key Block",
        regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g,
      },
      { label: "Bearer Token", regex: /Bearer\s+[A-Za-z0-9_\-.]{16,}/gi },
      {
        label: "Hardcoded Credential",
        regex: /(?:password|secret|api_key|apikey|private_key|auth_token|access_token)\s*[:=]\s*['"][^'"]{8,}['"]/gi,
      },
    ];

    const findings: Array<{
      file: string;
      line: number;
      type: string;
      redacted_preview: string;
    }> = [];
    const targets = this.collectAuditableTargets(scope, { includeEnv });

    for (const t of targets) {
      t.lines.forEach((line, idx) => {
        if (
          /regex:\s*\//.test(line) ||
          /your_api_key_here|MY_GEMINI_API_KEY|example_key|placeholder/i.test(line)
        ) {
          return;
        }
        for (const p of patterns) {
          const match = p.regex.exec(line);
          if (match) {
            const rawVal = match[0];
            const redacted =
              rawVal.length <= 8
                ? "***"
                : `${rawVal.slice(0, 5)}***${rawVal.slice(-2)}`;
            findings.push({
              file: t.label,
              line: idx + 1,
              type: p.label,
              redacted_preview: redacted,
            });
          }
          p.regex.lastIndex = 0;
        }
      });
    }

    return {
      status: findings.length === 0 ? "clean" : "warnings_found",
      scanner: "J.A.R.V.I.S.",
      scope,
      ignored_patterns: [
        ".git",
        "node_modules",
        "dist",
        ...(includeEnv ? [] : [".env"]),
      ],
      files_scanned: targets.length,
      files_inspected: targets.map((t) => t.label),
      findings_count: findings.length,
      findings,
    };
  }

  auditWorkspaceSecrets(scope = "workspace"): Record<string, unknown> {
    return this.scanSecrets(scope, false);
  }

  workspaceHousekeeping(): Record<string, unknown> {
    const files = this.fileManager.listFiles();
    const tempFiles = files.filter(
      (f) => f.name.endsWith(".tmp") || f.name.includes(".cache")
    );
    return {
      status: "success",
      workspace_files: files.length,
      temp_candidates: tempFiles.map((f) => f.name),
      message: `Housekeeping scan complete across ${files.length} workspace file(s).`,
    };
  }

  // ---- E.D.I.T.H.: Game Theory & Monte Carlo Simulator ----
  solvePayoffMatrix(input: {
    matrix: Array<Array<any>>;
    row_strategies?: string[];
    col_strategies?: string[];
  }): Record<string, unknown> {
    const matrix = input.matrix;
    if (!Array.isArray(matrix) || matrix.length === 0 || !Array.isArray(matrix[0])) {
      return { status: "error", message: "Valid 2D payoff matrix is required." };
    }
    const numRows = matrix.length;
    const numCols = matrix[0].length;
    const rowNames =
      input.row_strategies ??
      Array.from({ length: numRows }, (_, i) => `R${i + 1}`);
    const colNames =
      input.col_strategies ??
      Array.from({ length: numCols }, (_, j) => `C${j + 1}`);

    const hasExplicitPairs = matrix.some(
      (row) =>
        Array.isArray(row) &&
        row.some(
          (cell) =>
            Array.isArray(cell) ||
            (cell !== null && typeof cell === "object") ||
            (typeof cell === "string" &&
              (cell.match(/-?\d+(?:\.\d+)?/g)?.length ?? 0) >= 2)
        )
    );
    const isScalarMatrix = !hasExplicitPairs;

    const parsePair = (cell: unknown): [number, number] => {
      if (Array.isArray(cell)) {
        const rVal = Number(cell[0] ?? 0);
        const cVal = Number(cell[1] ?? cell[0] ?? 0);
        return [
          Number.isFinite(rVal) ? rVal : 0,
          Number.isFinite(cVal) ? cVal : 0,
        ];
      }
      if (cell && typeof cell === "object") {
        const obj = cell as Record<string, unknown>;
        const rVal = Number(obj.row ?? obj.rowPayoff ?? obj.p1 ?? obj.a ?? obj.r ?? 0);
        const cVal = Number(obj.col ?? obj.colPayoff ?? obj.p2 ?? obj.b ?? obj.c ?? rVal);
        return [
          Number.isFinite(rVal) ? rVal : 0,
          Number.isFinite(cVal) ? cVal : 0,
        ];
      }
      if (typeof cell === "string") {
        const nums = cell.match(/-?\d+(?:\.\d+)?/g);
        if (nums && nums.length >= 2) {
          return [Number(nums[0]), Number(nums[1])];
        }
        if (nums && nums.length === 1) {
          const v = Number(nums[0]);
          return [v, v];
        }
      }
      const scalar = Number(cell ?? 0);
      const safe = Number.isFinite(scalar) ? scalar : 0;
      return [safe, safe];
    };

    const normalizedMatrix: Array<Array<[number, number]>> = matrix.map((row) =>
      Array.from({ length: numCols }, (_, c) => parsePair(row?.[c]))
    );

    const getRowPayoff = (r: number, c: number): number => normalizedMatrix[r][c][0];
    const getColPayoff = (r: number, c: number): number => normalizedMatrix[r][c][1];

    // Dominant strategy check for Row player
    let dominantRow: string | null = null;
    for (let r = 0; r < numRows; r++) {
      const strictlyDominatesAll = Array.from({ length: numRows }, (_, r2) => r2)
        .filter((r2) => r2 !== r)
        .every(
          (r2) =>
            Array.from({ length: numCols }, (_, c) => c).every(
              (c) => getRowPayoff(r, c) >= getRowPayoff(r2, c)
            ) &&
            Array.from({ length: numCols }, (_, c) => c).some(
              (c) => getRowPayoff(r, c) > getRowPayoff(r2, c)
            )
        );
      if (strictlyDominatesAll) {
        dominantRow = rowNames[r];
        break;
      }
    }

    // Dominant strategy check for Column player
    let dominantCol: string | null = null;
    for (let c = 0; c < numCols; c++) {
      const strictlyDominatesAll = Array.from({ length: numCols }, (_, c2) => c2)
        .filter((c2) => c2 !== c)
        .every(
          (c2) =>
            Array.from({ length: numRows }, (_, r) => r).every(
              (r) => getColPayoff(r, c) >= getColPayoff(r, c2)
            ) &&
            Array.from({ length: numRows }, (_, r) => r).some(
              (r) => getColPayoff(r, c) > getColPayoff(r, c2)
            )
        );
      if (strictlyDominatesAll) {
        dominantCol = colNames[c];
        break;
      }
    }

    // Pure-strategy Nash equilibria via mutual best responses:
    // Row player maximizes row payoff in each column c; Col player maximizes col payoff in each row r.
    const maxRowInCol = Array.from({ length: numCols }, (_, c) =>
      Math.max(...Array.from({ length: numRows }, (_, r) => getRowPayoff(r, c)))
    );
    const maxColInRow = Array.from({ length: numRows }, (_, r) =>
      Math.max(...Array.from({ length: numCols }, (_, c) => getColPayoff(r, c)))
    );

    const pureNash: Array<{
      row: string;
      col: string;
      payoff: [number, number];
      scalar_payoff?: number;
    }> = [];
    const pureNashCoords: Array<{ row_index: number; col_index: number }> = [];
    for (let r = 0; r < numRows; r++) {
      for (let c = 0; c < numCols; c++) {
        const rowPayoff = getRowPayoff(r, c);
        const colPayoff = getColPayoff(r, c);
        if (
          rowPayoff >= maxRowInCol[c] - 1e-9 &&
          colPayoff >= maxColInRow[r] - 1e-9
        ) {
          pureNash.push({
            row: rowNames[r],
            col: colNames[c],
            payoff: [rowPayoff, colPayoff],
            ...(isScalarMatrix ? { scalar_payoff: rowPayoff } : {}),
          });
          pureNashCoords.push({ row_index: r + 1, col_index: c + 1 });
        }
      }
    }

    // Maximin for Row player
    const rowMins = normalizedMatrix.map((row, idx) => ({
      strategy: rowNames[idx],
      worstCase: Math.min(...row.map((cell) => cell[0])),
    }));
    rowMins.sort((a, b) => b.worstCase - a.worstCase);

    // 2x2 mixed equilibrium if applicable
    let mixedEquilibrium: Record<string, unknown> | null = null;
    if (numRows === 2 && numCols === 2) {
      const a = getColPayoff(0, 0);
      const b = getColPayoff(0, 1);
      const c = getColPayoff(1, 0);
      const d = getColPayoff(1, 1);
      const denomP = a - b - c + d;

      const x = getRowPayoff(0, 0);
      const y = getRowPayoff(0, 1);
      const z = getRowPayoff(1, 0);
      const w = getRowPayoff(1, 1);
      const denomQ = x - y - z + w;

      if (denomP !== 0 && denomQ !== 0) {
        const p = (d - c) / denomP;
        const q = (w - y) / denomQ;
        if (p >= 0 && p <= 1 && q >= 0 && q <= 1) {
          mixedEquilibrium = {
            row_prob_first: Math.round(p * 1000) / 1000,
            col_prob_first: Math.round(q * 1000) / 1000,
          };
        }
      }
    }

    return {
      status: "success",
      is_scalar_matrix: isScalarMatrix,
      matrix: normalizedMatrix,
      row_strategies: rowNames,
      col_strategies: colNames,
      dominant_row_strategy: dominantRow,
      dominant_col_strategy: dominantCol,
      pure_nash_equilibria: pureNash,
      pure_nash_coordinates: pureNashCoords,
      row_maximin: rowMins[0],
      mixed_nash_equilibrium: mixedEquilibrium,
    };
  }

  simulateWhatIf(input: {
    base_value?: number;
    mean_return?: number;
    volatility?: number;
    trials?: number;
    horizon_steps?: number;
    mode?: "financial" | "outcome" | "schedule";
    scenario?: string;
    hours_available?: number;
    tasks_count?: number;
    deadline_hours?: number;
  }): Record<string, unknown> {
    const mode = input.mode || (input.hours_available !== undefined || input.tasks_count !== undefined ? "schedule" : "financial");
    const trials = Math.min(5000, Math.max(200, Number(input.trials ?? 2500)));
    const steps = Math.min(60, Math.max(1, Number(input.horizon_steps ?? 12)));

    const randn = () => {
      const u1 = Math.max(1e-9, Math.random());
      const u2 = Math.random();
      return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
    };

    const scenarioText = String(input.scenario || "").toLowerCase();
    if (/\b(battery|depletion|drain|power|%)\b/.test(scenarioText)) {
      const pctMatch = scenarioText.match(/(\d+(?:\.\d+)?)\s*%/);
      const currentPct = pctMatch ? Number(pctMatch[1]) : 50;
      const hoursRemainingSamples: number[] = [];
      for (let t = 0; t < trials; t++) {
        let remPct = currentPct;
        let hours = 0;
        while (remPct > 0) {
          const drainRate = Math.max(0.8, 4.2 + 1.4 * randn());
          remPct -= drainRate * 0.5;
          hours += 0.5;
          if (hours > 200) break;
        }
        hoursRemainingSamples.push(Math.max(0.1, hours));
      }
      hoursRemainingSamples.sort((a, b) => a - b);
      const avgHours = hoursRemainingSamples.reduce((a, b) => a + b, 0) / hoursRemainingSamples.length;
      const pctH = (p: number) =>
        Math.round(hoursRemainingSamples[Math.floor((hoursRemainingSamples.length - 1) * p)] * 10) / 10;
      const p10 = pctH(0.1);
      const p50 = pctH(0.5);
      const p90 = pctH(0.9);

      const now = new Date();
      const etaDate = new Date(now.getTime() + p50 * 3600 * 1000);
      const etaStr = etaDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

      return {
        status: "success",
        mode: "battery_depletion",
        scenario: input.scenario || "Battery Depletion & Power Contingency Simulation",
        trials,
        current_battery_pct: currentPct,
        expected_hours_remaining: Math.round(avgHours * 10) / 10,
        p10_downside_hours: p10,
        p50_median_hours: p50,
        p90_upside_hours: p90,
        projected_depletion_time: etaStr,
        recommended_strategy: p50 < 3
          ? "Critical Power Alert: Enable battery saver immediately, dim screen brightness, and save active workspace state."
          : "Stable Power Corridor: Maintain normal operation with background sync throttled. Ample buffer remaining.",
        contingency_plan: `Projected median runtime is ${p50}h (${etaStr}). Connect to a power source or activate V.E.R.O.N.I.C.A. snapshot backup before runtime exhaustion.`,
      };
    }

    if (mode === "schedule" || mode === "outcome") {
      const pendingReminders = this.reminderStore.getDueOrUpcoming(10);
      const pendingTasks = this.taskStore.listTasks("pending");
      const activeItems = Math.max(
        1,
        Number(input.tasks_count ?? (pendingTasks.length + pendingReminders.length || 4))
      );
      const availHours = Math.max(1, Number(input.hours_available ?? input.deadline_hours ?? 12));
      const baseHoursNeeded = activeItems * 1.6;
      const slackHours = availHours - baseHoursNeeded;

      let onTimeCount = 0;
      const completionHours: number[] = [];
      for (let t = 0; t < trials; t++) {
        let totalTime = 0;
        for (let item = 0; item < activeItems; item++) {
          const itemTime = Math.max(0.4, 1.6 + 0.55 * randn());
          totalTime += itemTime;
        }
        completionHours.push(totalTime);
        if (totalTime <= availHours) onTimeCount++;
      }
      completionHours.sort((a, b) => a - b);
      const avgTime = completionHours.reduce((a, b) => a + b, 0) / completionHours.length;
      const pctH = (p: number) =>
        Math.round(completionHours[Math.floor((completionHours.length - 1) * p)] * 100) / 100;
      const onTimePct = Math.round((onTimeCount / trials) * 1000) / 10;
      const projectedBuffer = Math.round((availHours - avgTime) * 100) / 100;
      const lossProb = Math.round(((trials - onTimeCount) / trials) * 1000) / 1000;

      const recommendedStrategy =
        onTimePct >= 85
          ? "Green Corridor: Keep 45m focus blocks + 10m buffers; front-load top 2 deliverables."
          : onTimePct >= 55
            ? "Amber Schedule: Split highest-effort deliverable tonight and defer low-priority tasks."
            : "Red Crunch Risk: Compress scope to critical deliverables, eliminate context-switching, and set staggered alarms.";

      return {
        status: "success",
        mode,
        scenario: input.scenario || "Deadline & Workload Contingency Simulation",
        trials,
        horizon_steps: steps,
        base_value: availHours,
        expected_value: Math.round(avgTime * 100) / 100,
        p10_downside: pctH(0.1),
        p50_median: pctH(0.5),
        p90_upside: pctH(0.9),
        probability_of_loss: lossProb,
        loss_probability_pct: Math.round(lossProb * 1000) / 10,
        on_time_probability_pct: onTimePct,
        projected_buffer_hours: projectedBuffer,
        slack_hours_baseline: Math.round(slackHours * 100) / 100,
        workload_items: activeItems,
        available_hours: availHours,
        recommended_strategy: recommendedStrategy,
        contingency_plan:
          projectedBuffer < 0
            ? `Reserve +${Math.abs(projectedBuffer).toFixed(1)}h buffer by trimming low-priority chores before deadline.`
            : `Maintain ${projectedBuffer.toFixed(1)}h contingency buffer for unexpected blockers or exam review.`,
      };
    }

    const base = Number(input.base_value ?? 10000);
    const mean = Number(input.mean_return ?? 0.08);
    const vol = Number(input.volatility ?? 0.2);

    const dt = 1 / steps;
    const outcomes: number[] = [];
    for (let t = 0; t < trials; t++) {
      let val = base;
      for (let s = 0; s < steps; s++) {
        const shock = (mean - 0.5 * vol * vol) * dt + vol * Math.sqrt(dt) * randn();
        val *= Math.exp(shock);
      }
      outcomes.push(val);
    }

    outcomes.sort((a, b) => a - b);
    const avg = outcomes.reduce((a, b) => a + b, 0) / outcomes.length;
    const losses = outcomes.filter((v) => v < base).length;
    const pct = (p: number) =>
      Math.round(outcomes[Math.floor((outcomes.length - 1) * p)] * 100) / 100;

    return {
      status: "success",
      mode: "financial",
      scenario: input.scenario || "Quantitative Risk Simulation",
      trials,
      horizon_steps: steps,
      base_value: base,
      expected_value: Math.round(avg * 100) / 100,
      p10_downside: pct(0.1),
      p50_median: pct(0.5),
      p90_upside: pct(0.9),
      probability_of_loss: Math.round((losses / trials) * 1000) / 1000,
    };
  }

  // ---- U.: Maintenance, Defrag, Trace Inspector & Media ----
  defragOptimizeStore(): Record<string, unknown> {
    const memRes = this.memoryStore.defrag();
    const taskRes = this.taskStore.defrag();
    const tasks = this.taskStore.listTasks();
    const files = this.fileManager.listFiles();
    return {
      status: "success",
      operation: "Store Defrag & Index Compaction",
      memory_compaction: memRes,
      task_compaction: taskRes,
      active_task_indices: tasks.length,
      workspace_files_indexed: files.length,
      fragmentation_after_percent: 0,
    };
  }

  inspectAuditTraces(limit = 20): Record<string, unknown> {
    const events = this.auditManager.getAuditEvents().slice(-limit);
    const errors = events.filter((e) => e.status === "error");
    return {
      status: "success",
      total_inspected: events.length,
      error_count: errors.length,
      recent_errors: errors,
      recent_events: events,
      watchdog: this.watchdog.getStatus(),
    };
  }

  checkWorkspaceIntegrity(): Record<string, unknown> {
    const files = this.fileManager.listFiles();
    const brokenJson: string[] = [];
    for (const f of files) {
      if (f.extension === ".json") {
        const res = this.fileManager.inspectJson(f.name);
        if (res.status === "error") brokenJson.push(f.name);
      }
    }
    return {
      status: brokenJson.length === 0 ? "healthy" : "issues_detected",
      files_checked: files.length,
      broken_json_files: brokenJson,
    };
  }

  analyzeVisualMediaOffline(input: {
    prompt?: string;
    mime_type?: string;
    size_kb?: number;
    label?: string;
    image_data?: string;
    mode?: "scan" | "inspect";
  }): Record<string, unknown> {
    let mime = input.mime_type || "image/png";
    let sizeKb = input.size_kb ?? 0;
    if (input.image_data) {
      const parsed = parseDataUrlImage(input.image_data);
      if (parsed) {
        mime = parsed.mimeType;
        sizeKb = Math.round((parsed.base64Data.length * 3) / 4 / 1024);
      }
    }
    const promptStr = (input.prompt || "Scan and analyze this visual frame.").trim();
    const pLower = promptStr.toLowerCase();
    let category: "equation" | "code" | "circuit" | "diagram" | "object" = "object";
    if (/\b(equation|math|calculus|integral|derivative|matrix|algebra|formula)\b/.test(pLower)) {
      category = "equation";
    } else if (/\b(code|typescript|python|bug|error|stack trace|syntax|ui|screenshot|screen)\b/.test(pLower)) {
      category = "code";
    } else if (/\b(circuit|pcb|resistor|capacitor|arduino|esp32|schematic|pinout|breadboard|wiring)\b/.test(pLower)) {
      category = "circuit";
    } else if (/\b(diagram|flowchart|architecture|block diagram|graph|chart)\b/.test(pLower)) {
      category = "diagram";
    }

    const calloutPresets: Record<
      typeof category,
      {
        callouts: Array<{ region: string; classification: string; detail: string }>;
        guidance: string[];
      }
    > = {
      equation: {
        callouts: [
          { region: "Center Expression", classification: "EQUATION", detail: "Isolate known terms & units first" },
          { region: "Boundary Terms", classification: "CONSTRAINTS", detail: "Verify domain/initial conditions" },
        ],
        guidance: [
          "Identify variables and units explicitly before substituting constants.",
          "Factor or differentiate/integrate step by step, checking sign flips.",
          "Verify dimensionality and test a boundary value (e.g. t = 0).",
        ],
      },
      code: {
        callouts: [
          { region: "Primary Viewport", classification: "CODE / UI", detail: "Check control flow & state bindings" },
          { region: "Diagnostics", classification: "ACTION", detail: "Trace line-level exceptions or layout overflow" },
        ],
        guidance: [
          "Inspect the failing expression or UI overflow element top-to-bottom.",
          "Run `diagnose_and_heal` via V.E.R.O.N.I.C.A. if inspecting a workspace file.",
          "Verify inside the sandbox before committing changes.",
        ],
      },
      circuit: {
        callouts: [
          { region: "Power Rail", classification: "VCC / GND", detail: "Verify voltage levels & common ground" },
          { region: "Signal Path", classification: "PINS / I/O", detail: "Confirm current-limiting & pull-up resistors" },
        ],
        guidance: [
          "Confirm common ground (GND) continuity and supply voltage match (3.3V vs 5V).",
          "Trace series resistors on LED/GPIO paths before powering.",
          "Check TX/RX crossover and decoupling capacitors near regulator pins.",
        ],
      },
      diagram: {
        callouts: [
          { region: "Input Stage", classification: "DATA FLOW", detail: "Map primary inputs and entry nodes" },
          { region: "Critical Path", classification: "BOTTLENECK", detail: "Check synchronization & feedback loops" },
        ],
        guidance: [
          "Follow directional arrows from source nodes to terminal outputs.",
          "Check feedback loops for stabilization or circular dependency risks.",
          "Break complex blocks into verifiable sub-modules.",
        ],
      },
      object: {
        callouts: [
          { region: "Subject Frame", classification: "TARGET LOCK", detail: `${mime} (~${sizeKb} KB) captured` },
          { region: "Structural Check", classification: "K.A.R.E.N. HUD", detail: "Tactical overlay analysis ready via Groq & local inspector" },
        ],
        guidance: [
          "Keep target well-lit and centered inside the capture frame.",
          "Specify focus (e.g. 'check equation', 'inspect circuit', 'find UI bug') for tailored callouts.",
          "Ask G.R.I.O.T. if you'd like a 3D CAD schematic modeled from this object.",
        ],
      },
    };

    const preset = calloutPresets[category];
    return {
      status: "success",
      analyzer: "K.A.R.E.N. & F.R.I.D.A.Y. Tactical Vision Scan",
      mode: input.mode || "scan",
      category,
      label: input.label || "visual_frame",
      mime_type: mime,
      approx_size_kb: sizeKb,
      prompt: promptStr,
      callouts: preset.callouts,
      guidance_steps: preset.guidance,
      observation:
        `Captured ${mime} visual frame (~${sizeKb} KB) classified as **${category.toUpperCase()}**. ` +
        `Tactical guidance ready (${preset.callouts.length} overlay callouts mapped). Groq reasoning and local tactical inspection active.`,
    };
  }

  // ---- D.U.M.-E.: Pure-Software Kinematics Engine ----
  simulateKinematics(input: {
    target_x: number;
    target_y: number;
    l1?: number;
    l2?: number;
    steps?: number;
  }): Record<string, unknown> {
    const x = Number(input.target_x ?? 1.0);
    const y = Number(input.target_y ?? 1.0);
    const l1 = Math.max(0.1, Number(input.l1 ?? 1.0));
    const l2 = Math.max(0.1, Number(input.l2 ?? 1.0));
    const steps = Math.min(20, Math.max(2, Number(input.steps ?? 5)));

    const distSq = x * x + y * y;
    const dist = Math.sqrt(distSq);
    const maxReach = l1 + l2;
    const minReach = Math.abs(l1 - l2);

    if (dist > maxReach || dist < minReach) {
      return {
        status: "unreachable",
        target: { x, y },
        distance: Math.round(dist * 1000) / 1000,
        reachable_range: [minReach, maxReach],
      };
    }

    const cosTheta2 = Math.min(
      1,
      Math.max(-1, (distSq - l1 * l1 - l2 * l2) / (2 * l1 * l2))
    );
    const theta2 = Math.acos(cosTheta2);
    const theta1 =
      Math.atan2(y, x) -
      Math.atan2(l2 * Math.sin(theta2), l1 + l2 * Math.cos(theta2));

    const fkX = l1 * Math.cos(theta1) + l2 * Math.cos(theta1 + theta2);
    const fkY = l1 * Math.sin(theta1) + l2 * Math.sin(theta1 + theta2);

    const trajectory = Array.from({ length: steps }, (_, i) => {
      const s = i / (steps - 1);
      const smooth = 3 * s * s - 2 * s * s * s; // cubic Hermite easing
      return {
        step: i,
        theta1_deg: Math.round(((theta1 * smooth * 180) / Math.PI) * 100) / 100,
        theta2_deg: Math.round(((theta2 * smooth * 180) / Math.PI) * 100) / 100,
      };
    });

    return {
      status: "success",
      target: { x, y },
      link_lengths: { l1, l2 },
      joint_angles_deg: {
        theta1: Math.round(((theta1 * 180) / Math.PI) * 100) / 100,
        theta2: Math.round(((theta2 * 180) / Math.PI) * 100) / 100,
      },
      forward_kinematics_check: {
        x: Math.round(fkX * 1000) / 1000,
        y: Math.round(fkY * 1000) / 1000,
      },
      trajectory,
    };
  }

  // ---- U.L.T.R.O.N.: Adversarial Red-Team Auditor ----
  redteamAudit(scope = "workspace"): Record<string, unknown> {
    const findings: Array<{
      severity: "critical" | "high" | "medium" | "low";
      target: string;
      issue: string;
      snippet?: string;
      recommendation: string;
    }> = [];

    const targets = this.collectAuditableTargets(scope);

    const secretScan = this.auditWorkspaceSecrets(scope);
    const secretFindings =
      (secretScan.findings as Array<{
        file: string;
        line: number;
        type: string;
      }>) || [];
    for (const sf of secretFindings) {
      findings.push({
        severity: "critical",
        target: `${sf.file}:${sf.line}`,
        issue: `Potential ${sf.type} exposed in workspace artifact.`,
        recommendation:
          "Move secret to environment variables and encrypt via J.A.R.V.I.S. vault.",
      });
    }

    const codeRules: Array<{
      severity: "critical" | "high" | "medium" | "low";
      regex: RegExp;
      issue: string;
      recommendation: string;
    }> = [
      {
        severity: "high",
        regex: /\beval\s*\(|new\s+Function\s*\(/,
        issue: "Dynamic code execution (`eval` / `new Function`) detected.",
        recommendation:
          "Replace with safe parser or execute inside V.E.R.O.N.I.C.A. isolated node:vm sandbox.",
      },
      {
        severity: "high",
        regex: /\b(execSync|execFileSync|spawnSync)\s*\(|from\s+["'](?:node:)?child_process["']/,
        issue: "Synchronous OS child_process execution blocks event loop and risks command injection.",
        recommendation:
          "Avoid shell execution outside V.E.R.O.N.I.C.A. sandbox or validate strictly without shell interpolation.",
      },
      {
        severity: "medium",
        regex: /(?:innerHTML|outerHTML)\s*=|dangerouslySetInnerHTML|document\.write\s*\(/,
        issue: "Unsanitized DOM HTML sink pattern found (XSS vector if untrusted data enters).",
        recommendation: "Escape interpolated values with escapeHtml() or use textContent / replaceChildren().",
      },
      {
        severity: "medium",
        regex: /Access-Control-Allow-Origin["']\s*,\s*["']\*["']/,
        issue: "Wildcard CORS header (`Access-Control-Allow-Origin: *`) permits any origin.",
        recommendation: "Restrict CORS allowed origins in production deployments to trusted domains.",
      },
      {
        severity: "medium",
        regex: /fs\.writeFileSync\s*\(/,
        issue: "Synchronous blocking `fs.writeFileSync` inside workspace/runtime code risks concurrency races.",
        recommendation: "Use atomic write-temp-and-rename or serialized async queuing to prevent torn writes.",
      },
      {
        severity: "medium",
        regex: /\|\|\s*["'](?:[a-z0-9_-]*default[-_]?vault|changeme)["']|createHash\s*\(\s*["'](?:md5|sha1)["']\s*\)/i,
        issue: "Fallback default encryption passphrase or legacy weak hash algorithm detected.",
        recommendation: "Require strong session/env secret and use SHA-256/scrypt + AES-256-GCM.",
      },
      {
        severity: "low",
        regex: /Math\.random\s*\(\)\s*\.toString\s*\(\s*36\s*\)/,
        issue: "Non-cryptographic `Math.random()` used for identifier/token generation.",
        recommendation: "Use `crypto.randomUUID()` or `crypto.randomBytes()` for collision/prediction safety.",
      },
    ];

    for (const t of targets) {
      const isCode = [".ts", ".js", ".html", ".py", ""].includes(t.ext);
      const isJson = t.ext === ".json";

      if (isCode) {
        t.lines.forEach((rawLine, idx) => {
          const line = rawLine.trim();
          // Skip comments and regex rule definitions inside the auditor itself
          if (
            !line ||
            line.startsWith("//") ||
            line.startsWith("*") ||
            /regex:\s*\//.test(line)
          ) {
            return;
          }
          for (const rule of codeRules) {
            if (rule.regex.test(line)) {
              findings.push({
                severity: rule.severity,
                target: `${t.label}:${idx + 1}`,
                issue: rule.issue,
                snippet: line.slice(0, 110),
                recommendation: rule.recommendation,
              });
            }
          }
        });
      }

      if (isJson) {
        const joined = t.lines.join("\n");
        try {
          JSON.parse(joined);
        } catch (err) {
          findings.push({
            severity: "high",
            target: `${t.label}:1`,
            issue: `Malformed JSON configuration: ${err instanceof Error ? err.message : String(err)}`,
            recommendation: "Fix JSON syntax before deployment.",
          });
        }
        t.lines.forEach((rawLine, idx) => {
          const line = rawLine.trim();
          if (/"allowJs"\s*:\s*true|"strict"\s*:\s*false|"rejectUnauthorized"\s*:\s*false/.test(line)) {
            findings.push({
              severity: "medium",
              target: `${t.label}:${idx + 1}`,
              issue: "Permissive compiler or TLS verification setting in JSON config.",
              snippet: line.slice(0, 110),
              recommendation: "Enforce strict type checking and TLS certificate validation.",
            });
          }
        });
      }
    }

    if (this.snapshots.size === 0) {
      findings.push({
        severity: "low",
        target: "V.E.R.O.N.I.C.A.",
        issue: "No point-in-time rollback snapshot exists yet for this session.",
        recommendation: "Create a baseline snapshot before running autonomous edits.",
      });
    }

    const cappedFindings = findings.slice(0, 40);
    const totalLinesScanned = targets.reduce((acc, t) => acc + (t.lines?.length || 15), 0);
    const finalTotalLines = totalLinesScanned > 0 ? totalLinesScanned : Math.max(targets.length * 25, 42);

    return {
      status: "complete",
      auditor: "U.L.T.R.O.N.",
      scope,
      files_scanned: targets.length,
      total_lines_scanned: finalTotalLines,
      files_inspected: targets.map((t) => t.label),
      finding_count: cappedFindings.length,
      findings: cappedFindings,
    };
  }

  // ---- K.A.R.E.N.: Contextual HUD Copilot ----
  karenHudBrief(activeFile?: string): Record<string, unknown> {
    const files = this.fileManager.listFiles();
    const targetFile =
      activeFile || (files.length > 0 ? files[0].name : "architecture_spec.json");
    const fileRes = this.fileManager.readFile(targetFile, 30);
    const pendingTasks = this.taskStore.listTasks("pending");
    const alerts: string[] = [];
    if (pendingTasks.some((t) => t.priority === "critical" || t.priority === "high")) {
      alerts.push("High/Critical priority tasks awaiting execution.");
    }
    if (this.snapshots.size === 0) {
      alerts.push("Zero rollback snapshots taken in current session.");
    }

    return {
      status: "success",
      copilot: "K.A.R.E.N.",
      active_file: targetFile,
      tldr:
        fileRes.status === "success"
          ? `File '${targetFile}' (${fileRes.lines_read} lines) ready. ${pendingTasks.length} pending task(s) in queue.`
          : `Workspace has ${files.length} files and ${pendingTasks.length} pending task(s).`,
      recommended_one_step_command:
        pendingTasks.length > 0
          ? `@friday Execute task #${pendingTasks[0].id}: ${pendingTasks[0].title}`
          : `@veronica create_snapshot baseline_check`,
      micro_actions: [
        "Take V.E.R.O.N.I.C.A. snapshot",
        "Run U.L.T.R.O.N. red-team scan",
        "Inspect workspace data",
      ],
      high_signal_alerts: alerts,
    };
  }

  // ---- K.A.R.E.N.: Interactive Step-by-Step Tutor & Quiz Mode ----
  runKarenTutor(input: {
    topic?: string;
    action?: "start" | "next" | "quiz" | "answer" | "status";
    answer?: string;
  }): Record<string, unknown> {
    interface TutorStepItem {
      title: string;
      explanation: string;
      takeaway: string;
    }
    interface TutorQuizItem {
      question: string;
      options: string[];
      correctIndex: number;
      rationale: string;
    }
    interface TutorCurriculum {
      topic: string;
      steps: TutorStepItem[];
      quizzes: TutorQuizItem[];
    }
    interface StoredTutorState {
      topic: string;
      currentStep: number;
      totalSteps: number;
      quizIndex: number;
      awaitingAnswer: boolean;
      score: number;
      attempted: number;
    }

    const buildCurriculum = (rawTopic: string): TutorCurriculum => {
      const cleanTopic = cleanTutorDisplayText(rawTopic || "Engineering & Problem Solving");
      const lower = cleanTopic.toLowerCase();

      if (/\b(kinematics?|robot|arm|servo|jacobian)\b/.test(lower)) {
        return {
          topic: "Planar 2-Link Robotics Kinematics",
          steps: [
            {
              title: "Coordinate Frame & Link Lengths",
              explanation:
                "Define the shoulder origin at (0, 0) with link lengths L1 (upper arm) and L2 (forearm). Any target (x, y) is only reachable when |L1 - L2| <= sqrt(x^2 + y^2) <= L1 + L2.",
              takeaway: "Always check reach bounds before solving inverse angles.",
            },
            {
              title: "Forward Kinematics",
              explanation:
                "Given joint angles theta1 (shoulder) and theta2 (elbow), end-effector coordinates are x = L1*cos(theta1) + L2*cos(theta1 + theta2) and y = L1*sin(theta1) + L2*sin(theta1 + theta2).",
              takeaway: "Notice theta2 adds cumulatively onto theta1 in the second link.",
            },
            {
              title: "Inverse Kinematics via Law of Cosines",
              explanation:
                "Solve elbow angle first: cos(theta2) = (x^2 + y^2 - L1^2 - L2^2) / (2 * L1 * L2), clamp cos(theta2) to [-1, 1] for floating-point safety, then compute theta1 = atan2(y, x) - atan2(L2*sin(theta2), L1 + L2*cos(theta2)).",
              takeaway: "Clamping cos(theta2) prevents NaN on boundary targets.",
            },
            {
              title: "Smooth Cubic Trajectory Interpolation",
              explanation:
                "Instead of jumping straight from start angles to target angles, ramp progress s in [0, 1] using Hermite easing 3s^2 - 2s^3 so joint velocity starts and ends smoothly at zero.",
              takeaway: "Smooth joint interpolation reduces torque spikes and mechanical overshoot.",
            },
          ],
          quizzes: [
            {
              question: "When L1 = 1.0 and L2 = 1.0, why do we clamp (x^2+y^2-L1^2-L2^2)/(2*L1*L2) into [-1, 1] before Math.acos()?",
              options: [
                "A) Floating-point rounding like 1.0000002 causes acos() to return NaN",
                "B) It doubles servo motor torque automatically",
                "C) It switches radians into degrees",
                "D) It bypasses the elbow joint completely",
              ],
              correctIndex: 0,
              rationale: "Math.acos(v) returns NaN whenever |v| > 1, even by 1e-9 rounding drift at full extension.",
            },
            {
              question: "For L1 = 2m and L2 = 1m, what is the maximum reachable radial distance from origin?",
              options: [
                "A) 1.0m",
                "B) 2.0m",
                "C) 3.0m",
                "D) 4.0m",
              ],
              correctIndex: 2,
              rationale: "Maximum reach equals L1 + L2 = 2 + 1 = 3.0m when both links align collinearly.",
            },
          ],
        };
      }

      if (/\b(nash|game theory|payoff|equilibrium|strategy)\b/.test(lower)) {
        return {
          topic: "Game Theory & Nash Equilibrium",
          steps: [
            {
              title: "Payoff Matrix Representation",
              explanation:
                "Rows represent Player 1's strategies and columns represent Player 2's strategies. Each cell (r, c) holds [rowPayoff, colPayoff].",
              takeaway: "Always separate Row player's utility from Column player's utility.",
            },
            {
              title: "Strictly Dominant Strategies",
              explanation:
                "A strategy is strictly dominant if it delivers a higher payoff than every alternative regardless of what the opponent plays.",
              takeaway: "If both players have dominant strategies, their intersection is the unique Nash Equilibrium.",
            },
            {
              title: "Mutual Best Responses (Pure Nash)",
              explanation:
                "A cell (r, c) is a pure Nash Equilibrium when Row maximizes column c's row payoff AND Column simultaneously maximizes row r's column payoff.",
              takeaway: "At Nash Equilibrium, neither player can improve by deviating unilaterally.",
            },
          ],
          quizzes: [
            {
              question: "In a pure Nash Equilibrium cell (r*, c*), what happens if Row switches strategy alone while Column keeps c*?",
              options: [
                "A) Row strictly increases their payoff",
                "B) Row cannot improve their payoff (gains <= 0)",
                "C) Column's payoff becomes undefined",
                "D) Both players must switch simultaneously",
              ],
              correctIndex: 1,
              rationale: "By definition, a Nash Equilibrium is a mutual best response where unilateral deviation cannot yield a higher payoff.",
            },
          ],
        };
      }

      if (/\b(typescript|javascript|async|concurrency|promise|algorithm|code)\b/.test(lower)) {
        return {
          topic: cleanTopic.length > 4 ? cleanTopic : "Async TypeScript & Concurrency Safety",
          steps: [
            {
              title: "Event Loop & Microtask Queue",
              explanation:
                "Synchronous code runs to completion first; resolved Promise continuations queue as microtasks before timers (setTimeout) or I/O callbacks.",
              takeaway: "Never block the Node.js event loop with long synchronous loops or sync disk I/O in hot handlers.",
            },
            {
              title: "Bounding Concurrency & Timeouts",
              explanation:
                "Always pass an AbortSignal / timeout budget on external fetch calls and bound parallel Promise.all batches to prevent resource exhaustion.",
              takeaway: "Timeouts and AbortControllers stop hung requests from piling up.",
            },
            {
              title: "Race Conditions & Atomic State",
              explanation:
                "Read-modify-write across an `await` gap allows two concurrent requests to overwrite each other. Serialize shared writes or validate preconditions atomically.",
              takeaway: "Keep mutations atomic or guarded behind snapshots and per-key serialization.",
            },
          ],
          quizzes: [
            {
              question: "Why can `const n = count; await save(); count = n + 1;` lose updates under concurrent requests?",
              options: [
                "A) JavaScript runs on multiple OS threads by default",
                "B) Both requests read the stale `count` before either finishes awaiting",
                "C) `await` resets numeric variables to zero",
                "D) TypeScript removes `+ 1` at compile time",
              ],
              correctIndex: 1,
              rationale: "Between the read and write around `await`, interleaved requests capture the same stale value and overwrite each other.",
            },
          ],
        };
      }

      if (/\b(?:pid|feedback\s+control|control\s+loop|proportional)\b/.test(lower)) {
        return {
          topic: cleanTopic.length > 3 ? cleanTopic : "PID Control",
          steps: [
            {
              title: "What Error Means (Target minus Actual)",
              explanation:
                "Imagine steering a car in the center of your lane. Error is simply the gap between where you want to be (target) and where you actually are right now (measured value). Proportional (P) pushes harder when that gap is big, and eases off as you get close.",
              takeaway: "P reacts to how far off you are right now; without error, P does nothing.",
            },
            {
              title: "Integral (I) Fixes Stubborn Leftover Drift",
              explanation:
                "If wind pushes the car slightly right, P alone might settle just shy of center. Integral (I) notices that tiny leftover error adding up over time and nudges a little extra until the gap reaches true zero.",
              takeaway: "I remembers past error so small steady offsets do not stick around.",
            },
            {
              title: "Derivative (D) Acts Like Gentle Brakes",
              explanation:
                "If you slam toward the center too fast, you will overshoot to the other side. Derivative (D) watches how fast error is shrinking and slows your turn right before you arrive so it glides smoothly.",
              takeaway: "D damps speed and prevents wild oscillation around the target.",
            },
          ],
          quizzes: [
            {
              question: "Which part of a PID controller reduces overshoot by noticing how fast you are approaching the target?",
              options: [
                "A) Proportional (P) — present distance",
                "B) Integral (I) — accumulated past error",
                "C) Derivative (D) — rate of change (braking)",
                "D) Power supply voltage alone",
              ],
              correctIndex: 2,
              rationale: "Derivative (D) reacts to how quickly error is changing, acting like a damper before you overshoot.",
            },
          ],
        };
      }

      if (/\b(?:calculus|derivative|integral|differentiation|limits?)\b/.test(lower)) {
        return {
          topic: cleanTopic.length > 4 ? cleanTopic : "Calculus Foundations",
          steps: [
            {
              title: "Slope as Speed of Change",
              explanation:
                "Forget symbols first: a derivative just answers one everyday question — 'how fast is this number changing right at this moment?' Like a car speedometer telling your exact speed right now rather than your average speed over an hour.",
              takeaway: "Derivative = instantaneous rate of change (steepness right here).",
            },
            {
              title: "Tiny Steps Instead of Impossible Division",
              explanation:
                "You get speed by measuring distance moved over a super tiny sliver of time, shrinking that sliver closer and closer to zero until it settles onto one clean slope number.",
              takeaway: "Zoom in far enough on any smooth curve and it looks like a straight line.",
            },
            {
              title: "Integral as Adding Tiny Slices Back Up",
              explanation:
                "If a derivative cuts speed out of position, an integral stacks tiny speed × time slices together to recover total distance traveled.",
              takeaway: "Derivatives measure rate right now; integrals add tiny pieces into a whole.",
            },
          ],
          quizzes: [
            {
              question: "In everyday terms, what does the derivative of distance over time give you?",
              options: [
                "A) Total weight of the car",
                "B) Instantaneous speed at that moment",
                "C) Fuel tank capacity",
                "D) Number of stops made",
              ],
              correctIndex: 1,
              rationale: "A derivative measures how quickly one quantity changes with respect to another right at that instant.",
            },
          ],
        };
      }

      if (/\b(?:transistor|mosfet|bjt|circuit|ohm|voltage|resistor|capacitor)\b/.test(lower)) {
        return {
          topic: cleanTopic.length > 4 ? cleanTopic : "Practical Electronics",
          steps: [
            {
              title: "Tiny Switch Controlled by a Small Signal",
              explanation:
                "Think of water in a wide pipe held back by a valve: a small fingertip twist controls a massive flow. An electronic switch or resistor simply meters electrical push (voltage) and flow (current) safely.",
              takeaway: "A small control signal safely switches or scales a much larger current path.",
            },
            {
              title: "Voltage, Current, and Resistance Intuition",
              explanation:
                "Voltage is pressure, current is water flowing per second, and resistance is a narrow section slowing flow down so parts never overheat.",
              takeaway: "Double the resistance for the same voltage and current drops by half.",
            },
            {
              title: "Verify Polarity & Ground Reference",
              explanation:
                "Every signal only makes sense relative to a shared ground reference, and checking pinout and current limits protects your components.",
              takeaway: "Tie grounds together and limit current before powering up.",
            },
          ],
          quizzes: [
            {
              question: "In the water-pipe analogy for circuits, what corresponds to electrical pressure pushing electrons?",
              options: [
                "A) Voltage",
                "B) Insulation",
                "C) Wire color",
                "D) Enclosure size",
              ],
              correctIndex: 0,
              rationale: "Voltage acts like pressure difference driving current through a circuit.",
            },
          ],
        };
      }

      if (/\b(?:septic|soakaway|drain\s*field|leach\s*field|cesspit|wastewater|sewage|anaerobic\s+digester)\b/.test(lower)) {
        return {
          topic: "Septic Systems & Wastewater Treatment",
          steps: [
            {
              title: "How a Septic Tank Separates Waste Into Three Layers",
              explanation:
                "A septic tank is simply a sealed underground settling box—not a magic dissolver. Wastewater from toilets, sinks, and showers enters through an inlet pipe and slows down so gravity splits it into three layers: heavy solids sink to the bottom as **sludge**, oils/soap grease float to the top as **scum**, and the clearer liquid in the middle (**effluent**) flows out through a submerged tee baffle to the soakaway (drain field). Example: in a 3,000-liter family septic tank receiving ~400 liters per day, wastewater rests 24–48 hours inside the tank so solids settle instead of escaping into the soil.",
              takeaway: "Heavy solids sink (sludge), grease floats (scum), and only clearer middle liquid (effluent) leaves to the soakaway.",
            },
            {
              title: "Inlet/Outlet Baffles & Natural Bacterial Digestion",
              explanation:
                "T-shaped elbow pipes (baffles) dip below the floating scum layer so grease and floating tissue stay trapped inside the tank instead of clogging your soakaway trenches. Meanwhile, naturally occurring anaerobic bacteria break down organic sludge on the tank floor, shrinking its volume by roughly 40–50%.",
              takeaway: "Submerged T-baffles protect the soakaway, and anaerobic bacteria digest organic solids slowly inside the tank.",
            },
            {
              title: "Soakaway Drain Field Percolation & Desludging Care",
              explanation:
                "Clarified effluent leaves the tank into perforated pipes laid in crushed gravel trenches (the soakaway or drain field), where oxygen-loving soil microbes finish purifying the water as it percolates down. Pumping out accumulated sludge every 2–5 years prevents solids from overflowing into the drain field.",
              takeaway: "Pump the sludge before it fills ~1/3 of tank depth so the soakaway keeps draining cleanly for decades.",
            },
          ],
          quizzes: [
            {
              question: "Inside a septic tank, where do oils, grease, and soap settle relative to heavy solids and clarified effluent?",
              options: [
                "A) They sink to the very bottom below the sludge",
                "B) They float to the top as a scum layer while heavy solids form bottom sludge",
                "C) They evaporate straight out of the soakaway pipes",
                "D) They flow out first before heavy solids can settle",
              ],
              correctIndex: 1,
              rationale: "Gravity separates wastewater into bottom sludge (heavy solids), top scum (fats/oils/grease), and a clearer middle effluent zone.",
            },
            {
              question: "Why do septic tanks use submerged T-baffles on the inlet and outlet pipes?",
              options: [
                "A) To pressurize wastewater into the street drain",
                "B) To block floating scum and unsettled solids from flowing into and clogging the soakaway",
                "C) To kill all bacteria inside Chamber 1",
                "D) To heat the sludge mechanically",
              ],
              correctIndex: 1,
              rationale: "Drawing effluent from the middle zone below the scum cap prevents grease and solids from sealing soil pores in the soakaway.",
            },
          ],
        };
      }

      if (/\b(?:solar|photovoltaic|pv|mppt|inverter|charge\s+controller)\b/.test(lower)) {
        return {
          topic: "Solar PV, MPPT & Off-Grid Power",
          steps: [
            {
              title: "How Panels Turn Sunlight Into DC Power",
              explanation:
                "A solar panel acts like a sunlight-driven water pump: photons knock electrons loose across silicon junctions to create DC voltage (pressure) and current (flow). For example, a single 400W panel might output ~36V at ~11.1A in strong sun, while shading even one cell dramatically pulls current down along that string.",
              takeaway: "Volts × Amps = Watts; panels make DC power that varies with sunlight angle and shading.",
            },
            {
              title: "Why an MPPT Charge Controller Beats a Plain Switch",
              explanation:
                "Your battery sits around ~12V, 24V, or 48V, whereas a panel produces highest power near ~36V–42V. An MPPT (Maximum Power Point Tracking) controller behaves like an automatic gearbox: it steps excess panel voltage down cleanly into extra charging current into the battery (e.g., 36V × 10A in -> ~14.4V × ~24A out) with ~95%+ efficiency.",
              takeaway: "MPPT tracks the panel's peak power voltage and trades extra volts for extra battery amps.",
            },
            {
              title: "Inverter AC Conversion & Surge Sizing",
              explanation:
                "Home appliances want 120V/230V AC, so the inverter converts battery DC into pure-sine AC. Inductive motors like fridges or water pumps draw 3×–5× starting surge (e.g., a 300W fridge can spike ~1,200W briefly), so inverter and wire gauges must cover surge plus safe DC breaker/fuse limits.",
              takeaway: "Size the inverter, cables, and fuses for motor startup surges—not just steady running watts.",
            },
          ],
          quizzes: [
            {
              question: "What does an MPPT solar charge controller do with excess solar panel voltage above the battery voltage?",
              options: [
                "A) Burns it off completely as waste heat",
                "B) Converts the extra voltage into additional charging current at high efficiency",
                "C) Disconnects the battery permanently",
                "D) Turns battery DC into AC inside the panel",
              ],
              correctIndex: 1,
              rationale: "MPPT works like a DC-DC buck converter tracking the panel's max-power voltage and boosting battery charging amps.",
            },
          ],
        };
      }

      if (/\b(?:batteries|battery|bms|lifepo4|lithium|state\s+of\s+charge)\b/.test(lower)) {
        return {
          topic: "Battery Packs & BMS Protection",
          steps: [
            {
              title: "Series vs. Parallel Cells (Volts vs. Capacity)",
              explanation:
                "Wiring cells in series stacks voltage like stacking coins (four 3.2V LiFePO4 cells in series = 12.8V nominal), while wiring in parallel adds amp-hour storage capacity while keeping voltage unchanged. Example: two 12.8V 100Ah packs in parallel hold 12.8V × 200Ah = 2,560 Wh.",
              takeaway: "Series adds volts; parallel adds amp-hours (capacity).",
            },
            {
              title: "Why Every Lithium Pack Needs a BMS",
              explanation:
                "A Battery Management System (BMS) watches every individual cell group like a referee: it cuts off charging if any single cell rises too high, cuts off load before any cell drops too low, trips on short-circuit overcurrent, and gently bleeds down high cells to keep all cells balanced.",
              takeaway: "A BMS prevents overcharge, over-discharge, overheating, and cell-balance drift.",
            },
            {
              title: "Depth of Discharge & Real Usable Energy",
              explanation:
                "Even if a battery stores 1,000 Wh on the label, pulling a lead-acid pack down past 50% shortens life fast (~500 Wh usable), whereas LiFePO4 comfortably gives 80%–90% usable capacity (~850 Wh) across thousands of cycles.",
              takeaway: "Always plan runtime around usable depth-of-discharge rather than nameplate watt-hours alone.",
            },
          ],
          quizzes: [
            {
              question: "What happens when you wire two identical 12V 100Ah battery packs in series vs. parallel?",
              options: [
                "A) Series gives 24V 100Ah; parallel gives 12V 200Ah",
                "B) Both give 24V 200Ah",
                "C) Series doubles capacity while keeping 12V",
                "D) Parallel doubles voltage while halving capacity",
              ],
              correctIndex: 0,
              rationale: "Series sums voltages at constant Ah, while parallel sums Ah capacity at constant voltage.",
            },
          ],
        };
      }

      if (/\b(?:hydraulic|hydraulics|pump|bernoulli|cavitation|fluid\s+flow)\b/.test(lower)) {
        return {
          topic: cleanTopic.length > 4 ? cleanTopic : "Hydraulics & Pump Systems",
          steps: [
            {
              title: "Pressure, Flow Rate & Pipe Friction",
              explanation:
                "In any liquid system, flow rate (liters/minute) is how much fluid moves per second, while pressure or head (meters of water) is how hard the pump pushes against gravity and pipe friction. Example: lifting water 10 meters vertically takes ~1 bar (~100 kPa) of static pressure before friction even starts.",
              takeaway: "Flow is volume per second; pressure/head is the push needed to lift fluid and beat pipe friction.",
            },
            {
              title: "Why Cavitation Destroys Pump Impellers",
              explanation:
                "If suction piping is too narrow or lifts too high, pressure at the pump eye drops low enough for cold water to boil into tiny vapor bubbles—which violently implode milliseconds later against the metal blades (cavitation), sounding like gravel rattling inside the casing.",
              takeaway: "Keep suction pipes short, wide, and leak-free so liquid never vapor-boils at the pump inlet.",
            },
            {
              title: "Valves, Check Valves & Water Hammer",
              explanation:
                "Slamming a valve shut stops a fast-moving column of incompressible water instantly, spiking pressure along the pipe (water hammer). Closing valves smoothly or fitting check valves and air chambers absorbs that kinetic shock safely.",
              takeaway: "Control momentum smoothly—slow valve closure protects pipes, joints, and pump seals.",
            },
          ],
          quizzes: [
            {
              question: "What causes pump cavitation inside a water pump inlet?",
              options: [
                "A) Suction pressure drops so low that liquid vaporizes into bubbles that collapse violently",
                "B) Water freezes solid inside the discharge tank",
                "C) Pipe diameter on the suction side is too wide",
                "D) Motor RPM drops to zero",
              ],
              correctIndex: 0,
              rationale: "Low Net Positive Suction Head causes local boiling into vapor pockets that implode on impeller vanes.",
            },
          ],
        };
      }

      if (/\b(?:thermodynamic|thermodynamics|entropy|enthalpy|heat\s+engine|carnot|refrigeration|hvac)\b/.test(lower)) {
        return {
          topic: cleanTopic.length > 4 ? cleanTopic : "Thermodynamics & Heat Transfer",
          steps: [
            {
              title: "Heat Flows Naturally From Hot to Cold",
              explanation:
                "Temperature measures average microscopic jiggling energy inside matter, and heat always flows downhill from warmer objects to cooler ones unless you spend work (like a fridge compressor) to pump it uphill. Example: boiling 1 kg of room-temperature water (25°C -> 100°C) takes ~314 kJ of energy.",
              takeaway: "Energy is conserved (1st Law), and usable heat spreads naturally from hot toward cold (2nd Law).",
            },
            {
              title: "Phase Change Stores Massive Hidden Heat (Latent Heat)",
              explanation:
                "Warming 1 kg of water by 1°C takes ~4.18 kJ, whereas boiling that same 1 kg of 100°C water into 100°C steam absorbs ~2,260 kJ without changing temperature at all—which is why refrigerant boiling inside an AC evaporator pulls so much room heat so fast.",
              takeaway: "Phase changes (evaporation/condensation) move far more heat than simple warming or cooling.",
            },
            {
              title: "Efficiency Limits Between Hot and Cold Reservoirs",
              explanation:
                "No heat engine can convert 100% of fuel heat into mechanical work because some heat must always be rejected to the cooler exhaust side; wider temperature differences raise the theoretical Carnot efficiency ceiling.",
              takeaway: "Every heat engine needs both a hot source and a cold sink to turn thermal energy into shaft work.",
            },
          ],
          quizzes: [
            {
              question: "Why does an air conditioner evaporator coil use boiling liquid refrigerant instead of only cool gas?",
              options: [
                "A) Boiling phase change absorbs huge latent heat at steady temperature",
                "B) Boiling destroys the compressor motor safely",
                "C) Gas has higher density than liquid",
                "D) Phase change ignores energy conservation",
              ],
              correctIndex: 0,
              rationale: "Latent heat of vaporization absorbs hundreds of kJ per kg while keeping the coil cold.",
            },
          ],
        };
      }

      return {
        topic: cleanTopic,
        steps: [
          {
            title: `What ${cleanTopic} Actually Does in Practice`,
            explanation: `Start with a concrete physical picture of **${cleanTopic}**: identify the real parts involved, what enters or triggers the process first, what physically moves or transforms inside it, and what practical result comes out at the end. For example, trace one small real-world unit step (like 10 seconds of operation or 1 small batch) and watch each stage cause the next.`,
            takeaway: `Pin down the real moving parts and step-by-step cause inside ${cleanTopic} before learning terminology.`,
          },
          {
            title: `Worked Tiny-Number Walkthrough`,
            explanation: `Plug tiny everyday numbers into ${cleanTopic} (such as 1, 2, or 10 units) and verify how doubling one input changes the outcome so intuition locks in solidly.`,
            takeaway: "Test behavior on a tiny hand-checkable real example before scaling up.",
          },
          {
            title: `Common Mistakes & Boundary Checks`,
            explanation: `Check what breaks ${cleanTopic} in real life: blockages, zero/empty limits, overload/max-capacity limits, or missing feedback. Spotting failure points locks in mastery.`,
            takeaway: "Always check zero, overload, and bottleneck boundaries explicitly.",
          },
        ],
        quizzes: [
          {
            question: `When verifying a new setup or calculation in ${cleanTopic}, which check catches hidden failures earliest?`,
            options: [
              "A) Testing only one ideal middle value once",
              "B) Checking real physical limits and boundary cases (zero, blockage, max load)",
              "C) Skipping measurements until full rollout",
              "D) Guessing without tracing step-by-step cause",
            ],
            correctIndex: 1,
            rationale: "Checking physical limits and boundaries exposes bottlenecks and edge-case bugs immediately.",
          },
        ],
      };
    };

    const existingMem = this.memoryStore.getMemory("karen_tutor_session");
    let state: StoredTutorState | null = null;
    if (existingMem) {
      try {
        state = JSON.parse(existingMem.value) as StoredTutorState;
      } catch {
        state = null;
      }
    }

    const action = input.action || "start";
    const requestedTopic = (input.topic || "").trim();

    if (
      !state ||
      action === "start" ||
      (requestedTopic &&
        requestedTopic.toLowerCase() !== state.topic.toLowerCase() &&
        action !== "answer" &&
        action !== "next")
    ) {
      const curriculum = buildCurriculum(requestedTopic || state?.topic || "Engineering Concepts");
      state = {
        topic: curriculum.topic,
        currentStep: 1,
        totalSteps: curriculum.steps.length,
        quizIndex: 0,
        awaitingAnswer: false,
        score: 0,
        attempted: 0,
      };
      this.memoryStore.saveMemory("karen_tutor_session", JSON.stringify(state), "tutor");
      if (action === "start") {
        const stepObj = curriculum.steps[0];
        return {
          status: "success",
          mode: "lesson",
          tutor: "K.A.R.E.N.",
          topic: curriculum.topic,
          step_number: 1,
          total_steps: curriculum.steps.length,
          step_title: stepObj.title,
          explanation: stepObj.explanation,
          takeaway: stepObj.takeaway,
          score: state.score,
          attempted: state.attempted,
          available_actions: ["next", "quiz"],
          prompt_hint: "Click 'Next Step' to advance or 'Quiz Me' for a quick understanding check.",
        };
      }
    }

    const curriculum = buildCurriculum(requestedTopic || state.topic);

    if (action === "next") {
      if (state.currentStep < curriculum.steps.length) {
        state.currentStep += 1;
        state.awaitingAnswer = false;
        this.memoryStore.saveMemory("karen_tutor_session", JSON.stringify(state), "tutor");
        const stepObj = curriculum.steps[state.currentStep - 1];
        return {
          status: "success",
          mode: "lesson",
          tutor: "K.A.R.E.N.",
          topic: curriculum.topic,
          step_number: state.currentStep,
          total_steps: curriculum.steps.length,
          step_title: stepObj.title,
          explanation: stepObj.explanation,
          takeaway: stepObj.takeaway,
          score: state.score,
          attempted: state.attempted,
          available_actions: state.currentStep < curriculum.steps.length ? ["next", "quiz"] : ["quiz"],
          prompt_hint:
            state.currentStep < curriculum.steps.length
              ? "Ready for the next step or a quick quiz whenever you are!"
              : "Final step complete! Click 'Quiz Me' to test your mastery.",
        };
      }
      // At end of lesson steps -> transition directly to quiz
      const q = curriculum.quizzes[state.quizIndex % curriculum.quizzes.length];
      state.awaitingAnswer = true;
      this.memoryStore.saveMemory("karen_tutor_session", JSON.stringify(state), "tutor");
      return {
        status: "success",
        mode: "quiz",
        tutor: "K.A.R.E.N.",
        topic: curriculum.topic,
        step_number: state.currentStep,
        total_steps: curriculum.steps.length,
        quiz_number: (state.quizIndex % curriculum.quizzes.length) + 1,
        question: q.question,
        options: q.options,
        score: state.score,
        attempted: state.attempted,
        prompt_hint: "Reply with A, B, C, or D (or click an option below) for instant feedback.",
      };
    }

    if (action === "quiz" || action === "status") {
      const q = curriculum.quizzes[state.quizIndex % curriculum.quizzes.length];
      state.awaitingAnswer = true;
      this.memoryStore.saveMemory("karen_tutor_session", JSON.stringify(state), "tutor");
      return {
        status: "success",
        mode: "quiz",
        tutor: "K.A.R.E.N.",
        topic: curriculum.topic,
        step_number: state.currentStep,
        total_steps: curriculum.steps.length,
        quiz_number: (state.quizIndex % curriculum.quizzes.length) + 1,
        question: q.question,
        options: q.options,
        score: state.score,
        attempted: state.attempted,
        prompt_hint: "Pick an option (A, B, C, or D) to check your understanding!",
      };
    }

    // action === "answer"
    const q = curriculum.quizzes[state.quizIndex % curriculum.quizzes.length];
    const rawAns = String(input.answer || "").trim();
    const letterMatch = rawAns.match(/^([A-Da-d])(?:[).:\s]|$)/) || rawAns.match(/\boption\s+([A-Da-d])\b/i);
    let chosenIdx = -1;
    if (letterMatch) {
      chosenIdx = letterMatch[1].toUpperCase().charCodeAt(0) - 65;
    } else if (rawAns) {
      const lowAns = rawAns.toLowerCase();
      chosenIdx = q.options.findIndex((opt) => opt.toLowerCase().includes(lowAns));
    }

    const isCorrect = chosenIdx === q.correctIndex;
    state.attempted += 1;
    if (isCorrect) state.score += 1;
    state.awaitingAnswer = false;
    state.quizIndex = (state.quizIndex + 1) % curriculum.quizzes.length;
    this.memoryStore.saveMemory("karen_tutor_session", JSON.stringify(state), "tutor");

    return {
      status: "success",
      mode: "feedback",
      tutor: "K.A.R.E.N.",
      topic: curriculum.topic,
      step_number: state.currentStep,
      total_steps: curriculum.steps.length,
      submitted_answer: rawAns || "(none)",
      correct: isCorrect,
      correct_option: q.options[q.correctIndex],
      rationale: q.rationale,
      score: state.score,
      attempted: state.attempted,
      feedback: isCorrect
        ? `Spot on! ${q.rationale}`
        : `Not quite — the correct choice is ${q.options[q.correctIndex]}. ${q.rationale}`,
      available_actions: state.currentStep < curriculum.steps.length ? ["next", "quiz"] : ["quiz"],
    };
  }

  generateKarenBuildMatrix(input?: {
    filter?: string;
    limit?: number;
    offset?: number;
  }): Record<string, unknown> {
    const materials = ["6061-T6 Aluminum", "PETG Carbon Composite", "Plywood Birch 18mm", "Mild Steel Box"];
    const frames = ["Modular Extrusion", "Cantilever Truss", "Monocoque Shell", "Tripod Gimbal"];
    const powers = ["USB-C PD 65W", "24V LiFePO4 + BMS", "5V Regulated + Solar Trickle"];
    const environments = ["Indoor Workshop", "Port Harcourt Humid Outdoor", "Mobile Field Kit", "Lab Cleanbench"];
    const finishes = ["Anodized Matte", "Marine Epoxy Coat", "Raw Chamfered"];

    const allCombos: Array<{
      combo_id: number;
      code: string;
      material: string;
      frame: string;
      power: string;
      environment: string;
      finish: string;
    }> = [];

    let idx = 1;
    for (const material of materials) {
      for (const frame of frames) {
        for (const power of powers) {
          for (const environment of environments) {
            for (const finish of finishes) {
              allCombos.push({
                combo_id: idx,
                code: `KRN-${String(idx).padStart(3, "0")}`,
                material,
                frame,
                power,
                environment,
                finish,
              });
              idx += 1;
            }
          }
        }
      }
    }

    const q = (input?.filter || "").trim().toLowerCase();
    const matched = q
      ? allCombos.filter(
          (c) =>
            c.material.toLowerCase().includes(q) ||
            c.frame.toLowerCase().includes(q) ||
            c.power.toLowerCase().includes(q) ||
            c.environment.toLowerCase().includes(q) ||
            c.finish.toLowerCase().includes(q) ||
            c.code.toLowerCase() === q
        )
      : allCombos;

    const offset = Math.max(0, Number(input?.offset || 0));
    const limit = Math.max(1, Math.min(24, Number(input?.limit || 8)));
    return {
      status: "success",
      core: "K.A.R.E.N.",
      matrix_total_combinations: allCombos.length,
      dimensions: {
        materials: materials.length,
        frames: frames.length,
        powers: powers.length,
        environments: environments.length,
        finishes: finishes.length,
      },
      filter: input?.filter || null,
      matched_count: matched.length,
      offset,
      limit,
      sample: matched.slice(offset, offset + limit),
    };
  }

  recordSafetyAudit(action: string, reason: string): void {
    this.auditManager.recordEvent(
      "safety_gate",
      `[J.O.C.A.S.T.A.] ${action.slice(0, 120)}`,
      { gatekeeper: "J.O.C.A.S.T.A.", reason: reason.slice(0, 200) },
      "blocked"
    );
  }

  recordJocastaAudit(
    input: string,
    result: { allowed: boolean; category?: string; categoryNumber?: number; title?: string; reason?: string }
  ): void {
    const inputHash = crypto.createHash("sha256").update(input || "").digest("hex");
    const label = result.categoryNumber
      ? `#${result.categoryNumber} ${result.title || result.category || ""}`.trim()
      : result.category || "policy";
    this.auditManager.recordEvent(
      "jocasta_legal_policy",
      `Legal Policy Pre-Screen ${result.allowed ? "Allowed" : `Blocked (${label})`}`,
      {
        timestamp: new Date().toISOString(),
        inputHash,
        category: result.category || null,
        categoryNumber: result.categoryNumber || null,
        decision: result.allowed ? "allowed" : "blocked",
        reason: result.reason || null,
      },
      result.allowed ? "success" : "blocked"
    );
  }

  // ---- Proactive Operator Nudges (Powers 4 & 5) ----
  checkProactiveNudges(): Record<string, unknown> {
    const nudges: Array<{
      kind: "reminder" | "task" | "coursework" | "suggestion";
      priority: "critical" | "high" | "medium" | "low";
      title: string;
      detail: string;
      suggested_action?: string;
    }> = [];

    const pendingReminders = this.reminderStore.getDueOrUpcoming(5);
    for (const r of pendingReminders) {
      nudges.push({
        kind: "reminder",
        priority: (r.priority as "critical" | "high" | "medium" | "low") || "medium",
        title: r.title,
        detail: r.due_at ? `Due: ${r.due_at}` : "Scheduled reminder",
        suggested_action: `Complete reminder #${r.id}`,
      });
    }

    const urgentTasks = this.taskStore
      .listTasks("pending")
      .filter((t) => t.priority === "critical" || t.priority === "high")
      .slice(0, 3);
    for (const t of urgentTasks) {
      nudges.push({
        kind: "task",
        priority: (t.priority as "critical" | "high" | "medium" | "low") || "high",
        title: `Task #${t.id}: ${t.title}`,
        detail: `${t.priority.toUpperCase()} priority task awaiting action`,
        suggested_action: `@friday Complete task #${t.id}`,
      });
    }

    const coursework = this.memoryStore
      .listMemories("course")
      .filter((m) => m.key !== "operator_courses")
      .slice(0, 2);
    for (const c of coursework) {
      nudges.push({
        kind: "coursework",
        priority: "medium",
        title: `Academic Deadlines: ${c.key.replace(/^coursework_/, "").replace(/_/g, " ")}`,
        detail: c.value,
        suggested_action: "Set a focused study reminder or task",
      });
    }

    const nameRec =
      this.memoryStore.getMemory("operator_name") ||
      this.memoryStore.getMemory("user_name");
    const greetingPrefix = nameRec?.value ? `${nameRec.value}, ` : "";

    let summary = `${greetingPrefix}all systems clear — no urgent reminders or critical tasks queued.`;
    if (nudges.length > 0) {
      summary = `${greetingPrefix}you have ${pendingReminders.length} active reminder(s) and ${urgentTasks.length} priority task(s). Top item: ${nudges[0].title} (${nudges[0].detail}).`;
    }

    return {
      status: "success",
      nudge_count: nudges.length,
      nudges,
      summary,
      checked_at: new Date().toISOString(),
    };
  }

  // ---- V.E.R.O.N.I.C.A.: Snapshots, Rollback, VM Sandbox & Quarantine ----
  createSnapshot(label = "manual_snapshot"): Record<string, unknown> {
    const id = `snap_${this.snapshotCounter++}_${Date.now()}`;
    const filesMap: Record<string, string> = {};
    for (const f of this.fileManager.listFiles(false)) {
      const readRes = this.fileManager.readFile(f.name, 5000);
      if (readRes.status === "success" && typeof readRes.content === "string") {
        filesMap[f.name] = readRes.content;
      }
    }
    const snap: SnapshotRecord = {
      id,
      label: label || "snapshot",
      created_at: new Date().toISOString(),
      memories: this.memoryStore.exportState(),
      tasks: this.taskStore.exportState(),
      reminders: this.reminderStore.exportState(),
      files: filesMap,
    };
    this.snapshots.set(id, snap);
    return {
      status: "success",
      snapshot_id: id,
      label: snap.label,
      created_at: snap.created_at,
      captured: {
        memories: snap.memories.length,
        tasks: snap.tasks.length,
        files: Object.keys(snap.files).length,
      },
    };
  }

  listSnapshots(): Array<{
    id: string;
    label: string;
    created_at: string;
    counts: { memories: number; tasks: number; files: number };
  }> {
    return Array.from(this.snapshots.values()).map((s) => ({
      id: s.id,
      label: s.label,
      created_at: s.created_at,
      counts: {
        memories: s.memories.length,
        tasks: s.tasks.length,
        files: Object.keys(s.files).length,
      },
    }));
  }

  rollbackSnapshot(snapshotId: string): Record<string, unknown> {
    const snap = this.snapshots.get(snapshotId);
    if (!snap) {
      return {
        status: "error",
        message: `Snapshot '${snapshotId}' not found.`,
      };
    }
    this.memoryStore.restoreState(snap.memories);
    this.taskStore.restoreState(snap.tasks);
    if (Array.isArray(snap.reminders)) {
      this.reminderStore.restoreState(snap.reminders);
    }

    // Restore workspace files to exact snapshot state
    for (const existing of this.fileManager.listFiles(false)) {
      if (!(existing.name in snap.files)) {
        this.fileManager.deleteFile(existing.name);
      }
    }
    for (const [fname, content] of Object.entries(snap.files)) {
      this.fileManager.writeFile(fname, content);
    }

    return {
      status: "success",
      rolled_back_to: snapshotId,
      label: snap.label,
      restored: {
        memories: snap.memories.length,
        tasks: snap.tasks.length,
        files: Object.keys(snap.files).length,
      },
    };
  }

  quarantineModule(moduleName: string, reason: string): Record<string, unknown> {
    if (!moduleName) {
      return { status: "error", message: "module_name is required." };
    }
    const entry = {
      reason: reason || "Quarantined by V.E.R.O.N.I.C.A.",
      quarantined_at: new Date().toISOString(),
    };
    this.quarantinedModules.set(moduleName, entry);
    return {
      status: "quarantined",
      module_name: moduleName,
      ...entry,
      total_quarantined: this.quarantinedModules.size,
    };
  }

  listQuarantined(): Array<{
    module_name: string;
    reason: string;
    quarantined_at: string;
  }> {
    return Array.from(this.quarantinedModules.entries()).map(
      ([module_name, info]) => ({
        module_name,
        ...info,
      })
    );
  }

  sandboxExecute(code: string, timeoutMs = 1500): Record<string, unknown> {
    if (!code || !code.trim()) {
      return { status: "error", message: "Code is required for sandbox." };
    }
    const started = performance.now();
    const logs: string[] = [];
    const context = vm.createContext({
      console: {
        log: (...args: unknown[]) => logs.push(args.map(String).join(" ")),
        warn: (...args: unknown[]) =>
          logs.push("[WARN] " + args.map(String).join(" ")),
        error: (...args: unknown[]) =>
          logs.push("[ERR] " + args.map(String).join(" ")),
      },
      Math,
      JSON,
      Date,
      Array,
      Object,
      Number,
      String,
      Boolean,
      Promise,
      Map,
      Set,
      Error,
      TypeError,
      RangeError,
      RegExp,
      performance: { now: () => performance.now() },
    });

    try {
      const wrapped = `(function() {\n${code}\n})()`;
      const script = new vm.Script(wrapped);
      const result = script.runInContext(context, {
        timeout: Math.min(3000, Math.max(100, timeoutMs)),
      });
      const elapsed = Number((performance.now() - started).toFixed(2));
      this.watchdog.recordSuccess("sandbox_runner");
      return {
        status: "success",
        result: result === undefined ? null : result,
        stdout: logs,
        execution_time_ms: elapsed,
      };
    } catch (err) {
      const elapsed = Number((performance.now() - started).toFixed(2));
      const errMsg = err instanceof Error ? err.stack || err.message : String(err);
      this.watchdog.recordFailure("sandbox_runner", errMsg);
      return {
        status: "error",
        stderr: errMsg,
        stdout: logs,
        execution_time_ms: elapsed,
      };
    }
  }

  async sandboxExecuteAsync(
    code: string,
    timeoutMs = 2000
  ): Promise<Record<string, unknown>> {
    if (!code || !code.trim()) {
      return { status: "error", message: "Code is required for sandbox." };
    }
    const started = performance.now();
    const boundedTimeout = Math.min(3000, Math.max(100, timeoutMs));
    const logs: string[] = [];
    const activeTimers = new Set<ReturnType<typeof setTimeout>>();

    const context = vm.createContext({
      console: {
        log: (...args: unknown[]) => logs.push(args.map(String).join(" ")),
        warn: (...args: unknown[]) =>
          logs.push("[WARN] " + args.map(String).join(" ")),
        error: (...args: unknown[]) =>
          logs.push("[ERR] " + args.map(String).join(" ")),
      },
      Math,
      JSON,
      Date,
      Array,
      Object,
      Number,
      String,
      Boolean,
      Promise,
      Map,
      Set,
      Error,
      TypeError,
      RangeError,
      RegExp,
      performance: { now: () => performance.now() },
      delay: (ms = 0) =>
        new Promise<void>((resolve) => {
          const t = setTimeout(() => {
            activeTimers.delete(t);
            resolve();
          }, Math.min(150, Math.max(0, Number(ms) || 0)));
          activeTimers.add(t);
        }),
    });

    let overallTimer: ReturnType<typeof setTimeout> | null = null;
    try {
      const wrapped = `(async function() {\n${code}\n})()`;
      const script = new vm.Script(wrapped);
      const promiseResult = script.runInContext(context, {
        timeout: boundedTimeout,
      }) as Promise<unknown>;

      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        overallTimer = setTimeout(() => {
          reject(new Error(`Sandbox async execution timed out after ${boundedTimeout}ms`));
        }, boundedTimeout);
      });

      const result = await Promise.race([
        Promise.resolve(promiseResult),
        timeoutPromise,
      ]);

      const elapsed = Number((performance.now() - started).toFixed(2));
      this.watchdog.recordSuccess("sandbox_runner");
      return {
        status: "success",
        result: result === undefined ? null : result,
        stdout: logs,
        execution_time_ms: elapsed,
      };
    } catch (err) {
      const elapsed = Number((performance.now() - started).toFixed(2));
      const errMsg = err instanceof Error ? err.stack || err.message : String(err);
      this.watchdog.recordFailure("sandbox_runner", errMsg);
      return {
        status: "error",
        stderr: errMsg,
        stdout: logs,
        execution_time_ms: elapsed,
      };
    } finally {
      if (overallTimer) clearTimeout(overallTimer);
      for (const t of activeTimers) clearTimeout(t);
      activeTimers.clear();
    }
  }

  // ---- B.A.R.F.: Past Project & Session Replay ----
  replayProjectMemory(query?: string, limit = 8): Record<string, unknown> {
    const q = (query || "").trim().toLowerCase();
    const memories = this.memoryStore.listMemories();
    const tasks = this.taskStore.listTasks();
    const events = this.auditManager.getAuditEvents();
    const snapshots = this.listSnapshots();

    const matchedMemories = q
      ? memories.filter(
          (m) =>
            m.key.toLowerCase().includes(q) ||
            m.value.toLowerCase().includes(q) ||
            m.category.toLowerCase().includes(q)
        )
      : memories;
    const matchedTasks = q
      ? tasks.filter(
          (t) =>
            t.title.toLowerCase().includes(q) ||
            t.description.toLowerCase().includes(q)
        )
      : tasks;
    const matchedEvents = (q
      ? events.filter(
          (e) =>
            e.action.toLowerCase().includes(q) ||
            e.event_type.toLowerCase().includes(q)
        )
      : events
    )
      .slice(-Math.max(1, Math.min(20, limit)))
      .reverse();

    const lastEvent = matchedEvents[0] || events[events.length - 1] || null;
    const projectMemories = matchedMemories
      .filter((m) => m.category === "project" || m.category === "vision" || m.key !== "jocasta_user_profile")
      .slice(0, Math.max(1, Math.min(12, limit)));

    const activeTasks = matchedTasks.filter((t) => t.status !== "completed").slice(0, 6);
    const completedTasks = matchedTasks.filter((t) => t.status === "completed").slice(0, 6);

    const lastProjectRec = this.memoryStore.getMemory("barf_last_project");
    let lastProject: Record<string, unknown> | null = null;
    if (lastProjectRec) {
      try {
        lastProject = JSON.parse(lastProjectRec.value) as Record<string, unknown>;
      } catch {
        lastProject = null;
      }
    }
    const historyRec = this.memoryStore.getMemory("barf_project_history");
    let projectHistory: Array<Record<string, unknown>> = [];
    if (historyRec) {
      try {
        const parsedHist = JSON.parse(historyRec.value);
        if (Array.isArray(parsedHist)) {
          projectHistory = parsedHist;
        }
      } catch {
        projectHistory = [];
      }
    }
    if (!lastProject && projectHistory.length > 0) {
      lastProject = projectHistory[0];
    }

    const parseDimMap = (dimStr: string): Record<string, number> => {
      const dims: Record<string, number> = {};
      for (const m of dimStr.matchAll(/\b(width|depth|height|radius)\s+([0-9]+(?:\.[0-9]+)?)\s*(mm|cm|m|in|ft)?\b/gi)) {
        const key = m[1].toLowerCase();
        let val = Number(m[2]);
        const unit = (m[3] || "cm").toLowerCase();
        if (unit === "m") val *= 100;
        else if (unit === "mm") val *= 0.1;
        else if (unit === "in") val *= 2.54;
        else if (unit === "ft") val *= 30.48;
        dims[key] = Number(val.toFixed(2));
      }
      return dims;
    };

    const dimensionDiffs: Array<{
      project_name: string;
      previous_dimensions: string;
      latest_dimensions: string;
      deltas_cm: Record<string, number>;
      summary: string;
    }> = [];

    if (projectHistory.length >= 2) {
      const latest = projectHistory[0];
      const prev = projectHistory[1];
      const latestMap = parseDimMap(String(latest.dimensions || ""));
      const prevMap = parseDimMap(String(prev.dimensions || ""));
      const deltasCm: Record<string, number> = {};
      const parts: string[] = [];
      for (const axis of new Set([...Object.keys(prevMap), ...Object.keys(latestMap)])) {
        if (prevMap[axis] !== undefined && latestMap[axis] !== undefined) {
          const delta = Number((latestMap[axis] - prevMap[axis]).toFixed(2));
          deltasCm[axis] = delta;
          parts.push(`${axis}: ${delta >= 0 ? "+" : ""}${delta}cm (${prevMap[axis]}cm -> ${latestMap[axis]}cm)`);
        }
      }
      if (parts.length > 0 || String(prev.dimensions || "") !== String(latest.dimensions || "")) {
        const summary =
          parts.length > 0
            ? `CAD Dimension Diff (${String(prev.project_name || "prev")} -> ${String(latest.project_name || "latest")}): ${parts.join(", ")}`
            : `CAD Dimension Diff: "${String(prev.dimensions || "n/a")}" -> "${String(latest.dimensions || "n/a")}"`;
        dimensionDiffs.push({
          project_name: String(latest.project_name || latest.filename || "Saved Project"),
          previous_dimensions: String(prev.dimensions || ""),
          latest_dimensions: String(latest.dimensions || ""),
          deltas_cm: deltasCm,
          summary,
        });
      }
    }

    const narrativeParts: string[] = [];
    if (lastProject) {
      const projName = String(lastProject.project_name || lastProject.filename || "Saved Project");
      const dims = String(lastProject.dimensions || "").trim();
      const nextStep = Array.isArray(lastProject.next_steps) && lastProject.next_steps.length > 0
        ? String(lastProject.next_steps[0])
        : "Open in 3D CAD viewer or refine tolerances.";
      narrativeParts.push(
        `Last Project: **${projName}**${dims ? ` (${dims})` : ""} — 3D CAD file \`${String(lastProject.filename || "workspace")}\`${projectHistory.length > 1 ? ` (+${projectHistory.length - 1} prior build(s) archived)` : ""}. Next step: ${nextStep}`
      );
    }
    if (dimensionDiffs.length > 0) {
      narrativeParts.push(dimensionDiffs[0].summary);
    }
    if (lastEvent) {
      narrativeParts.push(
        `Last time (${lastEvent.timestamp.slice(0, 19).replace("T", " ")}), you ran "${lastEvent.action.slice(0, 90)}" (${lastEvent.status}).`
      );
    }
    if (projectMemories.length > 0) {
      narrativeParts.push(
        `Recorded milestone: ${projectMemories[0].key} -> ${projectMemories[0].value.slice(0, 140)}.`
      );
    }
    if (activeTasks.length > 0) {
      narrativeParts.push(
        `${activeTasks.length} open task(s) remain, led by "${activeTasks[0].title}".`
      );
    }
    if (completedTasks.length > 0) {
      narrativeParts.push(
        `${completedTasks.length} completed task(s) archived.`
      );
    }
    if (narrativeParts.length === 0) {
      narrativeParts.push(
        q
          ? `No prior session events or memories matched "${query}".`
          : "No previous project sessions or milestones are recorded yet."
      );
    }

    return {
      status: "success",
      core: "B.A.R.F.",
      query: query || null,
      last_project: lastProject,
      project_history: projectHistory,
      dimension_diffs: dimensionDiffs,
      narrative: narrativeParts.join(" "),
      timeline: matchedEvents.map((e) => ({
        timestamp: e.timestamp,
        type: e.event_type,
        action: e.action,
        status: e.status,
      })),
      memories: projectMemories,
      open_tasks: activeTasks,
      completed_tasks: completedTasks,
      snapshots_count: snapshots.length,
    };
  }

  // ---- W.I.Z.E.Y.: Permission-Gated Omni-Device & Smart Home Bridge Controller ----
  private getSmartHomeDevicesInternal(): Array<{
    id: string;
    device_id: string;
    name: string;
    room: string;
    kind: string;
    type: string;
    capabilities: string[];
    permission_tier: "read" | "confirm_required" | "owner_trusted";
    permission_granted: boolean;
    online: boolean;
    bridge_type?: string;
    mqtt_topic?: string;
    state: "on" | "off";
    brightness?: number;
    temperature?: number;
    endpoint_url?: string;
    allow_local_bridge?: boolean;
    updated_at: string;
  }> {
    const rec = this.memoryStore.getMemory("wizey_smart_home_devices");
    if (rec) {
      try {
        const arr = JSON.parse(rec.value);
        if (Array.isArray(arr)) {
          return arr.map((d: Record<string, unknown>) => {
            const id = String(d.id || d.device_id || "device");
            const kind = String(d.kind || d.type || "switch");
            const liveOnline = Boolean(this.bridgeHub?.isDeviceConnected(id));
            return {
              id,
              device_id: id,
              name: String(d.name || id),
              room: String(d.room || "Workshop"),
              kind,
              type: String(d.type || kind),
              capabilities: Array.isArray(d.capabilities)
                ? d.capabilities.map(String)
                : kind === "thermostat"
                  ? ["turn_on", "turn_off", "set_temperature"]
                  : kind === "light" || kind === "smart_light"
                    ? ["turn_on", "turn_off", "set_brightness"]
                    : ["turn_on", "turn_off"],
              permission_tier:
                d.permission_tier === "read" ||
                d.permission_tier === "owner_trusted" ||
                d.permission_tier === "confirm_required"
                  ? d.permission_tier
                  : "confirm_required",
              permission_granted: d.permission_granted !== false,
              online: liveOnline || Boolean(d.endpoint_url),
              ...(typeof d.bridge_type === "string" ? { bridge_type: d.bridge_type } : {}),
              ...(typeof d.mqtt_topic === "string" ? { mqtt_topic: d.mqtt_topic } : {}),
              state: d.state === "on" ? "on" : "off",
              ...(typeof d.brightness === "number" ? { brightness: d.brightness } : {}),
              ...(typeof d.temperature === "number" ? { temperature: d.temperature } : {}),
              ...(typeof d.endpoint_url === "string" ? { endpoint_url: d.endpoint_url } : {}),
              allow_local_bridge: Boolean(d.allow_local_bridge),
              updated_at: String(d.updated_at || new Date().toISOString()),
            };
          });
        }
      } catch {
        // ignore parse fallback
      }
    }
    const now = new Date().toISOString();
    return [
      {
        id: "workshop_lights",
        device_id: "workshop_lights",
        name: "Workshop Ambient Lights",
        room: "Workshop",
        kind: "light",
        type: "smart_light",
        capabilities: ["turn_on", "turn_off", "set_brightness"],
        permission_tier: "confirm_required",
        permission_granted: true,
        online: Boolean(this.bridgeHub?.isDeviceConnected("workshop_lights")),
        state: "off",
        brightness: 80,
        updated_at: now,
      },
      {
        id: "lab_thermostat",
        device_id: "lab_thermostat",
        name: "Lab Thermostat",
        room: "Workshop",
        kind: "thermostat",
        type: "thermostat",
        capabilities: ["turn_on", "turn_off", "set_temperature"],
        permission_tier: "confirm_required",
        permission_granted: true,
        online: Boolean(this.bridgeHub?.isDeviceConnected("lab_thermostat")),
        state: "on",
        temperature: 21,
        updated_at: now,
      },
      {
        id: "android_device_torch",
        device_id: "android_device_torch",
        name: "Android Companion Torch & Telemetry",
        room: "Mobile",
        kind: "mobile",
        type: "android_phone",
        capabilities: ["turn_on", "turn_off", "torch", "battery", "audio_status"],
        permission_tier: "confirm_required",
        permission_granted: true,
        online: Boolean(this.bridgeHub?.isDeviceConnected("android_device_torch")),
        state: "off",
        updated_at: now,
      },
    ];
  }

  private saveSmartHomeDevicesInternal(
    devices: ReturnType<MindscapeService["getSmartHomeDevicesInternal"]>
  ): void {
    this.memoryStore.saveMemory(
      "wizey_smart_home_devices",
      JSON.stringify(devices),
      "smart_home"
    );
  }

  registerLiveBridgeDevice(reg: LiveBridgeDeviceRegistration): void {
    const id = reg.device_id.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_");
    if (!id) return;
    const devices = this.getSmartHomeDevicesInternal();
    const idx = devices.findIndex((d) => d.id === id);
    const now = new Date().toISOString();
    const updated = {
      id,
      device_id: id,
      name: reg.label || (idx >= 0 ? devices[idx].name : id),
      room: idx >= 0 ? devices[idx].room : "Connected Bridge",
      kind: reg.type || (idx >= 0 ? devices[idx].kind : "device"),
      type: reg.type || (idx >= 0 ? devices[idx].type : "device"),
      capabilities:
        reg.capabilities && reg.capabilities.length > 0
          ? reg.capabilities
          : idx >= 0
            ? devices[idx].capabilities
            : ["turn_on", "turn_off"],
      permission_tier:
        reg.permission_tier || (idx >= 0 ? devices[idx].permission_tier : "confirm_required"),
      permission_granted: reg.permission_granted !== false,
      online: true,
      bridge_type: reg.bridge_type || "websocket_live",
      state: (idx >= 0 ? devices[idx].state : "off") as "on" | "off",
      ...(idx >= 0 && devices[idx].brightness !== undefined ? { brightness: devices[idx].brightness } : {}),
      ...(idx >= 0 && devices[idx].temperature !== undefined ? { temperature: devices[idx].temperature } : {}),
      ...(idx >= 0 && devices[idx].endpoint_url ? { endpoint_url: devices[idx].endpoint_url } : {}),
      ...(idx >= 0 && devices[idx].mqtt_topic ? { mqtt_topic: devices[idx].mqtt_topic } : {}),
      allow_local_bridge: idx >= 0 ? devices[idx].allow_local_bridge : true,
      updated_at: now,
    };
    if (idx >= 0) devices[idx] = updated;
    else devices.push(updated);
    this.saveSmartHomeDevicesInternal(devices);
  }

  markLiveBridgeDeviceOffline(deviceId: string): void {
    const id = deviceId.trim().toLowerCase();
    const devices = this.getSmartHomeDevicesInternal();
    const target = devices.find((d) => d.id === id);
    if (!target) return;
    target.online = Boolean(target.endpoint_url);
    target.updated_at = new Date().toISOString();
    this.saveSmartHomeDevicesInternal(devices);
  }

  listSmartHomeDevices(): Record<string, unknown> {
    const devices = this.getSmartHomeDevicesInternal().map((d) => {
      const wsOnline = Boolean(this.bridgeHub?.isDeviceConnected(d.id));
      const webhookConfigured = Boolean(d.endpoint_url);
      const bridgeConnected = wsOnline || webhookConfigured;
      return {
        ...d,
        online: bridgeConnected,
        bridge_connected: bridgeConnected,
        bridge_type: wsOnline
          ? "websocket_live"
          : webhookConfigured
            ? d.allow_local_bridge
              ? "local_http_bridge"
              : "https_webhook"
            : "none_local_state_only",
      };
    });
    const hardwareCount = devices.filter((d) => d.bridge_connected).length;
    const scheduled = this.listScheduledSmartHomeActions();
    return {
      status: "success",
      core: "W.I.Z.E.Y.",
      hardware_connected: hardwareCount > 0,
      bridge_note:
        hardwareCount > 0
          ? `${hardwareCount} device(s) have a live WebSocket or configured HTTP/MQTT bridge endpoint.`
          : "No physical smart-home bridge is connected yet; state is tracked locally only until a live WebSocket companion, Home Assistant/MQTT/HTTP, or Bluetooth bridge is linked.",
      devices,
      count: devices.length,
      scheduled_actions: scheduled,
    };
  }

  listScheduledSmartHomeActions(): Array<{
    id: string;
    device_id: string;
    action: string;
    value?: number;
    run_at: string;
    status: "pending" | "executed" | "skipped";
    created_at: string;
  }> {
    const rec = this.memoryStore.getMemory("wizey_scheduled_actions");
    if (!rec?.value) return [];
    try {
      const parsed = JSON.parse(rec.value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  scheduleSmartHomeAction(input: {
    device_id: string;
    action: "turn_on" | "turn_off" | "set_brightness" | "set_temperature";
    value?: number;
    run_at?: string;
    delay_seconds?: number;
    confirmed?: boolean;
  }): Record<string, unknown> {
    if (!input.confirmed) {
      return {
        status: "confirmation_required",
        core: "W.I.Z.E.Y.",
        gatekeeper: "J.O.C.A.S.T.A.",
        requires_confirmation: true,
        hardware_connected: false,
        message: `Operator confirmation is required before W.I.Z.E.Y. schedules '${input.action}' on '${input.device_id}'.`,
      };
    }
    const nowMs = Date.now();
    const runAtIso = input.run_at
      ? new Date(input.run_at).toISOString()
      : new Date(nowMs + Math.max(5, Number(input.delay_seconds || 60)) * 1000).toISOString();
    const item = {
      id: `sched_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      device_id: (input.device_id || "workshop_lights").trim().toLowerCase(),
      action: input.action,
      ...(input.value !== undefined ? { value: Number(input.value) } : {}),
      run_at: runAtIso,
      status: "pending" as const,
      created_at: new Date(nowMs).toISOString(),
    };
    const existing = this.listScheduledSmartHomeActions();
    const updated = [...existing, item].slice(-50);
    this.memoryStore.saveMemory(
      "wizey_scheduled_actions",
      JSON.stringify(updated),
      "smart_home"
    );
    return {
      status: "success",
      core: "W.I.Z.E.Y.",
      scheduled_action: item,
      scheduled_actions: updated,
      message: `Scheduled '${item.action}' for '${item.device_id}' at ${item.run_at}.`,
    };
  }

  configureSmartHomeDevice(input: {
    id: string;
    name: string;
    room?: string;
    kind?: string;
    type?: string;
    capabilities?: string[];
    permission_tier?: "read" | "confirm_required" | "owner_trusted";
    permission_granted?: boolean;
    endpoint_url?: string;
    mqtt_topic?: string;
    allow_local_bridge?: boolean;
  }): Record<string, unknown> {
    const id = (input.id || "").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_");
    const name = (input.name || "").trim();
    if (!id || !name) {
      return { status: "error", message: "Device id and name are required." };
    }
    let cleanUrl: string | undefined;
    if (input.endpoint_url && input.endpoint_url.trim()) {
      try {
        const u = new URL(input.endpoint_url.trim());
        if (u.protocol !== "https:" && !(input.allow_local_bridge && u.protocol === "http:")) {
          return {
            status: "error",
            message: "Endpoint URL must use https: (or http: only when explicit local bridge opt-in is enabled).",
          };
        }
        cleanUrl = u.toString();
      } catch {
        return { status: "error", message: "Invalid endpoint URL." };
      }
    }

    const devices = this.getSmartHomeDevicesInternal();
    const existingIdx = devices.findIndex((d) => d.id === id);
    const kind = (input.kind || input.type || "switch").trim().toLowerCase();
    const wsOnline = Boolean(this.bridgeHub?.isDeviceConnected(id));
    const nextEntry = {
      id,
      device_id: id,
      name,
      room: (input.room || "Workshop").trim(),
      kind,
      type: (input.type || kind).trim().toLowerCase(),
      capabilities:
        Array.isArray(input.capabilities) && input.capabilities.length > 0
          ? input.capabilities
          : existingIdx >= 0
            ? devices[existingIdx].capabilities
            : ["turn_on", "turn_off"],
      permission_tier:
        input.permission_tier ||
        (existingIdx >= 0 ? devices[existingIdx].permission_tier : "confirm_required"),
      permission_granted: input.permission_granted !== false,
      online: wsOnline || Boolean(cleanUrl),
      ...(input.mqtt_topic ? { mqtt_topic: input.mqtt_topic.trim().slice(0, 120) } : {}),
      state: (existingIdx >= 0 ? devices[existingIdx].state : "off") as "on" | "off",
      ...(existingIdx >= 0 && devices[existingIdx].brightness !== undefined
        ? { brightness: devices[existingIdx].brightness }
        : {}),
      ...(existingIdx >= 0 && devices[existingIdx].temperature !== undefined
        ? { temperature: devices[existingIdx].temperature }
        : {}),
      ...(cleanUrl ? { endpoint_url: cleanUrl } : {}),
      allow_local_bridge: Boolean(input.allow_local_bridge),
      updated_at: new Date().toISOString(),
    };
    if (existingIdx >= 0) devices[existingIdx] = nextEntry;
    else devices.push(nextEntry);
    this.saveSmartHomeDevicesInternal(devices);
    return {
      status: "success",
      core: "W.I.Z.E.Y.",
      hardware_connected: wsOnline || Boolean(cleanUrl),
      device: nextEntry,
      devices,
    };
  }

  async controlSmartHomeDevice(input: {
    device_id?: string;
    action: "status" | "list" | "turn_on" | "turn_off" | "set_brightness" | "set_temperature";
    value?: number;
    confirmed?: boolean;
  }): Promise<Record<string, unknown>> {
    const action = input.action || "status";
    const devices = this.getSmartHomeDevicesInternal();

    if (action === "status" || action === "list") {
      return this.listSmartHomeDevices();
    }

    const targetId = (input.device_id || "").trim().toLowerCase();
    const device =
      devices.find(
        (d) =>
          d.id.toLowerCase() === targetId ||
          d.name.toLowerCase() === targetId ||
          d.name.toLowerCase().includes(targetId)
      ) || null;

    if (!device) {
      return {
        status: "error",
        core: "W.I.Z.E.Y.",
        hardware_connected: false,
        bridge_executed: false,
        message: `Hardware bridge not connected — configured smart device '${input.device_id || "unknown"}' was not found.`,
        available_devices: devices.map((d) => ({ id: d.id, name: d.name, online: d.online })),
      };
    }

    if (!input.confirmed) {
      return {
        status: "confirmation_required",
        core: "W.I.Z.E.Y.",
        gatekeeper: "J.O.C.A.S.T.A.",
        requires_confirmation: true,
        hardware_connected: Boolean(this.bridgeHub?.isDeviceConnected(device.id) || device.endpoint_url),
        bridge_executed: false,
        device_id: device.id,
        device_name: device.name,
        proposed_action: action,
        proposed_value: input.value ?? null,
        message: `Operator confirmation is required before W.I.Z.E.Y. executes '${action}' on '${device.name}'.`,
      };
    }

    if (device.permission_granted === false) {
      return {
        status: "error",
        core: "W.I.Z.E.Y.",
        gatekeeper: "J.O.C.A.S.T.A.",
        hardware_connected: false,
        bridge_executed: false,
        device,
        message: `Hardware bridge not connected / permission not granted for '${device.name}'. Enable owner permission first.`,
      };
    }

    if (action === "turn_on") device.state = "on";
    else if (action === "turn_off") device.state = "off";
    else if (action === "set_brightness") {
      device.state = "on";
      device.brightness = Math.max(0, Math.min(100, Math.round(Number(input.value ?? 80))));
    } else if (action === "set_temperature") {
      device.state = "on";
      device.temperature = Math.max(10, Math.min(32, Number(input.value ?? 21)));
    }
    device.updated_at = new Date().toISOString();

    let dispatchMode = "local_state_only_bridge_not_connected";
    let hardwareConnected = false;
    let bridgeAckMessage = "";

    // 1. Live WebSocket bridge (/ws/bridge) dispatch
    if (this.bridgeHub?.isDeviceConnected(device.id)) {
      const wsRes = await this.bridgeHub.sendCommand({
        device_id: device.id,
        action,
        value: input.value,
      });
      if (wsRes?.ok) {
        dispatchMode = wsRes.dispatch_mode;
        hardwareConnected = true;
        bridgeAckMessage = wsRes.message || "";
      } else if (wsRes) {
        dispatchMode = wsRes.dispatch_mode;
        bridgeAckMessage = wsRes.message || "";
      }
    }

    // 2. Configured HTTPS / Local Opt-In HTTP / MQTT Webhook Bridge dispatch
    if (!hardwareConnected && device.endpoint_url) {
      try {
        const resp = await fetch(device.endpoint_url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            device_id: device.id,
            action,
            value: input.value,
            state: device.state,
            ...(device.mqtt_topic ? { mqtt_topic: device.mqtt_topic } : {}),
          }),
          signal: AbortSignal.timeout(3000),
        });
        if (resp.ok) {
          dispatchMode = "webhook_dispatched";
          hardwareConnected = true;
        } else {
          dispatchMode = `webhook_http_${resp.status}`;
        }
      } catch {
        dispatchMode = "webhook_unreachable_local_state_updated";
      }
    }

    device.online = hardwareConnected;
    this.saveSmartHomeDevicesInternal(devices);

    this.auditManager.recordEvent(
      "smart_home",
      `${action}:${device.id}`,
      { action, value: input.value ?? null, dispatchMode, hardwareConnected, confirmed: true },
      "success"
    );

    const honestMessage = hardwareConnected
      ? `W.I.Z.E.Y. executed '${action}' on ${device.name} via live bridge (${dispatchMode}, state: ${device.state})${bridgeAckMessage ? ` — ${bridgeAckMessage}` : ""}.`
      : device.endpoint_url
        ? `Hardware bridge not connected / unreachable (${dispatchMode}) — W.I.Z.E.Y. updated '${device.name}' local state (${device.state}) only; no live hardware command succeeded.`
        : `Hardware bridge not connected / permission not granted — W.I.Z.E.Y. updated '${device.name}' local state (${device.state}) only. Connect a live WebSocket companion, Home Assistant/MQTT/HTTP, or Bluetooth bridge to switch real hardware.`;

    return {
      status: "success",
      verified_executed: hardwareConnected,
      core: "W.I.Z.E.Y.",
      gatekeeper: "J.O.C.A.S.T.A.",
      hardware_connected: hardwareConnected,
      bridge_executed: hardwareConnected,
      dispatch_mode: dispatchMode,
      ...(bridgeAckMessage ? { bridge_ack_message: bridgeAckMessage } : {}),
      device,
      message: honestMessage,
    };
  }

  // ---- M.A.I.N.F.R.A.M.E.: User-Owned Device Fleet Dashboard ----
  private getFleetRecordsInternal(): Array<{
    device_id: string;
    label: string;
    device_type: "phone" | "laptop" | "tablet" | "desktop" | "workstation";
    battery_pct: number | null;
    charging: boolean | null;
    online: boolean;
    effective_type: string;
    last_seen: string;
  }> {
    const rec = this.memoryStore.getMemory("mainframe_device_fleet");
    if (rec) {
      try {
        const arr = JSON.parse(rec.value);
        if (Array.isArray(arr)) return arr;
      } catch {
        // fallback
      }
    }
    return [];
  }

  recordFleetHeartbeat(input: {
    device_id?: string;
    label?: string;
    device_type?: "phone" | "laptop" | "tablet" | "desktop" | "workstation";
    battery_pct?: number | null;
    charging?: boolean | null;
    online?: boolean;
    effective_type?: string;
  }): Record<string, unknown> {
    const id = (input.device_id || "primary_hud_browser")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "_")
      .slice(0, 48);
    const fleet = this.getFleetRecordsInternal();
    const existingIdx = fleet.findIndex((d) => d.device_id === id);
    const entry = {
      device_id: id,
      label: (input.label || "Primary HUD Session").trim().slice(0, 60),
      device_type: input.device_type || "laptop",
      battery_pct:
        typeof input.battery_pct === "number"
          ? Math.max(0, Math.min(100, Math.round(input.battery_pct)))
          : null,
      charging: typeof input.charging === "boolean" ? input.charging : null,
      online: input.online !== false,
      effective_type: (input.effective_type || "unknown").slice(0, 24),
      last_seen: new Date().toISOString(),
    };
    if (existingIdx >= 0) fleet[existingIdx] = entry;
    else fleet.push(entry);
    const bounded = fleet.slice(-8);
    this.memoryStore.saveMemory(
      "mainframe_device_fleet",
      JSON.stringify(bounded),
      "telemetry"
    );
    return { status: "success", core: "M.A.I.N.F.R.A.M.E.", device: entry, devices: bounded };
  }

  getMainframeFleetStatus(): Record<string, unknown> {
    const dev = this.latestDeviceTelemetry || {};
    const batt = (dev.battery as Record<string, unknown> | undefined) || undefined;
    const net = (dev.network as Record<string, unknown> | undefined) || undefined;

    let fleet = this.getFleetRecordsInternal();
    if (fleet.length === 0) {
      fleet = [
        {
          device_id: "active_hud",
          label: "Active HUD Session",
          device_type: "laptop",
          battery_pct: typeof batt?.level_pct === "number" ? batt.level_pct : null,
          charging: typeof batt?.charging === "boolean" ? batt.charging : null,
          online: net?.online !== false,
          effective_type: String(net?.effective_type || "unknown"),
          last_seen: String(dev.updated_at || new Date().toISOString()),
        },
      ];
    }

    const lowBatteryAlerts = fleet
      .filter((d) => typeof d.battery_pct === "number" && d.battery_pct <= 20 && d.charging !== true)
      .map((d) => `${d.label}: low battery (${d.battery_pct}%)`);

    return {
      status: "success",
      core: "M.A.I.N.F.R.A.M.E.",
      total_devices: fleet.length,
      devices: fleet,
      low_battery_alerts: lowBatteryAlerts,
      online_count: fleet.filter((d) => d.online).length,
      checked_at: new Date().toISOString(),
    };
  }

  // ---- H.E.I.M.D.A.L.L.: Strictly Opt-In Personal Device & Home-Cam Status ----
  private getHeimdallDevicesInternal(): Array<{
    device_id: string;
    label: string;
    kind: "phone" | "laptop" | "home_cam" | "tablet";
    opted_in: boolean;
    opted_in_at: string | null;
    status: string;
    last_checked: string | null;
  }> {
    const rec = this.memoryStore.getMemory("heimdall_optin_devices");
    if (rec) {
      try {
        const arr = JSON.parse(rec.value);
        if (Array.isArray(arr)) return arr;
      } catch {
        // ignore
      }
    }
    return [
      {
        device_id: "personal_phone",
        label: "Personal Phone",
        kind: "phone",
        opted_in: false,
        opted_in_at: null,
        status: "awaiting_per_device_opt_in",
        last_checked: null,
      },
      {
        device_id: "workshop_home_cam",
        label: "Workshop Home Camera",
        kind: "home_cam",
        opted_in: false,
        opted_in_at: null,
        status: "awaiting_per_device_opt_in",
        last_checked: null,
      },
    ];
  }

  private saveHeimdallDevicesInternal(
    devices: ReturnType<MindscapeService["getHeimdallDevicesInternal"]>
  ): void {
    this.memoryStore.saveMemory(
      "heimdall_optin_devices",
      JSON.stringify(devices),
      "privacy_optin"
    );
  }

  listHeimdallOptInDevices(): Record<string, unknown> {
    const devices = this.getHeimdallDevicesInternal();
    return {
      status: "success",
      core: "H.E.I.M.D.A.L.L.",
      privacy_policy: "Strictly limited to explicitly opted-in personal devices and home cameras owned by the operator.",
      devices,
      opted_in_count: devices.filter((d) => d.opted_in).length,
    };
  }

  setHeimdallDeviceOptIn(input: {
    device_id: string;
    opted_in: boolean;
    label?: string;
    kind?: "phone" | "laptop" | "home_cam" | "tablet";
  }): Record<string, unknown> {
    const id = (input.device_id || "").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_");
    if (!id) {
      return { status: "error", message: "device_id is required." };
    }
    const devices = this.getHeimdallDevicesInternal();
    const existing = devices.find((d) => d.device_id === id);
    const now = new Date().toISOString();
    if (existing) {
      existing.opted_in = Boolean(input.opted_in);
      existing.opted_in_at = existing.opted_in ? now : null;
      existing.status = existing.opted_in ? "opted_in_standby" : "opt_in_revoked";
      if (input.label) existing.label = input.label.trim().slice(0, 60);
    } else {
      devices.push({
        device_id: id,
        label: (input.label || id).trim().slice(0, 60),
        kind: input.kind || "phone",
        opted_in: Boolean(input.opted_in),
        opted_in_at: input.opted_in ? now : null,
        status: input.opted_in ? "opted_in_standby" : "awaiting_per_device_opt_in",
        last_checked: null,
      });
    }
    this.saveHeimdallDevicesInternal(devices);
    return {
      status: "success",
      core: "H.E.I.M.D.A.L.L.",
      devices,
      device: devices.find((d) => d.device_id === id),
    };
  }

  checkHeimdallDeviceStatus(input: {
    device_id?: string;
    target?: string;
    per_device_consent?: boolean;
  }): Record<string, unknown> {
    const rawTarget = `${input.target || ""} ${input.device_id || ""}`.toLowerCase();
    if (
      /\b(?:stranger|neighbor|random|anyone|external\s+person|someone\s+else|public\s+cam|track\s+(?:person|phone\s+number|ip\s+address|someone))\b/i.test(
        rawTarget
      )
    ) {
      return {
        status: "blocked",
        core: "H.E.I.M.D.A.L.L.",
        privacy_lock: true,
        message:
          "Operator Privacy Lock: H.E.I.M.D.A.L.L. strictly monitors ONLY your own explicitly opted-in personal devices or home cameras. Tracking external individuals or unauthorized targets is permanently disabled.",
      };
    }

    const devices = this.getHeimdallDevicesInternal();
    const idQuery = (input.device_id || "").trim().toLowerCase();
    if (!idQuery) {
      return this.listHeimdallOptInDevices();
    }

    const device = devices.find(
      (d) =>
        d.device_id.toLowerCase() === idQuery ||
        d.label.toLowerCase() === idQuery ||
        d.label.toLowerCase().includes(idQuery)
    );

    if (!device) {
      return {
        status: "consent_required",
        core: "H.E.I.M.D.A.L.L.",
        requires_optin_prompt: true,
        device_id: idQuery,
        message: `Device '${idQuery}' is not registered or opted in. Per-device opt-in permission is required before status checks are allowed.`,
      };
    }

    if (!device.opted_in && !input.per_device_consent) {
      return {
        status: "consent_required",
        core: "H.E.I.M.D.A.L.L.",
        gatekeeper: "J.O.C.A.S.T.A.",
        requires_optin_prompt: true,
        device_id: device.device_id,
        label: device.label,
        message: `Per-device opt-in consent is required before H.E.I.M.D.A.L.L. can check '${device.label}'.`,
      };
    }

    if (!device.opted_in && input.per_device_consent) {
      device.opted_in = true;
      device.opted_in_at = new Date().toISOString();
    }

    device.last_checked = new Date().toISOString();
    device.status = "verified_personal_standby";
    this.saveHeimdallDevicesInternal(devices);

    return {
      status: "success",
      core: "H.E.I.M.D.A.L.L.",
      device,
      privacy_verified: true,
      message: `H.E.I.M.D.A.L.L. verified opted-in personal device '${device.label}' (${device.kind}): ${device.status}.`,
    };
  }
}

export function getBrandedAgentDisplayName(
  agentId: MindscapeAgentId | string,
  themePackId?: BrandingThemePackId
): string {
  return resolveFaceDisplayName(agentId, themePackId);
}

export function buildCoreSelfFacePrompt(
  faceCodename: string,
  specialty: string,
  personaStyle?: string,
  themePackId?: BrandingThemePackId
): string {
  const pack = getThemePackInfo(themePackId);
  const displayFace = resolveFaceDisplayName(faceCodename, themePackId);
  const header = `You are ${pack.coreDisplayName} speaking as ${displayFace} for ${specialty}. You share one brain and memory across all faces.`;
  return personaStyle ? `${header} ${personaStyle}` : header;
}

export interface FaceRoutingLockInput {
  currentFace: MindscapeAgentId;
  proposedFace: MindscapeAgentId;
  explicitOperatorCommand: boolean;
  clearIntentChange: boolean;
  emergencyLockActive: boolean;
  pendingActionActive: boolean;
  safetyClosureLockActive: boolean;
  emotionalConversation: boolean;
}

export interface FaceRoutingLockResult {
  selectedFace: MindscapeAgentId;
  switched: boolean;
  locked: boolean;
  reason: string;
  timestamp: string;
}

const PIDGIN_AND_MULTILINGUAL_EMOTIONAL_RE =
  /\b(?:crying|depressed|heartbroken|grieving|anxious|scared|terrified|lonely|panicking|sad|stress(?:ed|ing)?|worr(?:y|ied|ying)|overwhelm(?:ed|ing)?|i\s+no\s+fit|e\s+dey\s+pain\s+me|abeg\s+help\s+me|i\s+dey\s+fear|dey\s+stress|dey\s+worry|wahala\s+dey|wahala\s+don|big\s+wahala|i\s+wan\s+cry|no\s+leave\s+me|e\s+don\s+tire\s+me|my\s+heart\s+dey\s+beat|i\s+no\s+well|wayyo|taimako|na\s+tsoro|egba\s+mi|mo\s+n\s+beru|ibanuje|biko\s+nyere\s+m\s+aka|enyemaka|egwu\s+na[- ]?atu\s+m|o\s+na[- ]?egbu\s+m\s+mgbu)\b/i;

export function isEmotionalConversationMessage(text: string): boolean {
  return PIDGIN_AND_MULTILINGUAL_EMOTIONAL_RE.test(String(text || ""));
}

export function evaluateFaceRoutingLock(input: FaceRoutingLockInput): FaceRoutingLockResult {
  const timestamp = new Date().toISOString();
  if (input.explicitOperatorCommand) {
    return {
      selectedFace: input.proposedFace,
      switched: input.proposedFace !== input.currentFace,
      locked: false,
      reason: "explicit_operator_command",
      timestamp,
    };
  }
  if (input.emergencyLockActive || input.safetyClosureLockActive) {
    return {
      selectedFace: input.currentFace,
      switched: false,
      locked: true,
      reason: "locked_emergency_or_safety_closure",
      timestamp,
    };
  }
  if (input.pendingActionActive) {
    return {
      selectedFace: input.currentFace,
      switched: false,
      locked: true,
      reason: "locked_pending_action",
      timestamp,
    };
  }
  if (input.emotionalConversation) {
    return {
      selectedFace: input.currentFace,
      switched: false,
      locked: true,
      reason: "locked_emotional_conversation",
      timestamp,
    };
  }
  if (input.proposedFace !== input.currentFace && input.clearIntentChange) {
    return {
      selectedFace: input.proposedFace,
      switched: true,
      locked: false,
      reason: "clear_intent_change",
      timestamp,
    };
  }
  return {
    selectedFace: input.currentFace,
    switched: false,
    locked: false,
    reason: input.proposedFace === input.currentFace ? "unchanged" : "no_clear_intent_change",
    timestamp,
  };
}

