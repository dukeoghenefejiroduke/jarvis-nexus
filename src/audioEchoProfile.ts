export type AudioRouteMode = "phone_speaker" | "earpods";

export interface AudioEchoProfile {
  mode: AudioRouteMode;
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
  sidetoneEnabled: boolean;
  monitoringGain: number;
  bargeInThreshold: number;
  sustainedFramesRequired: number;
  muteMicWhileSpeaking: boolean;
  speechEndBlankingMs: number;
  toneEndBlankingMs: number;
  speakerOutputSubtractionGain: number;
  echoDetectThreshold: number;
  echoDuckStep: number;
  minSpeakerVolume: number;
  bargeInCooldownMs: number;
}

export const AUDIO_ECHO_PROFILES: Record<AudioRouteMode, AudioEchoProfile> = {
  phone_speaker: {
    mode: "phone_speaker",
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    sidetoneEnabled: false,
    monitoringGain: 0,
    bargeInThreshold: 0.068,
    sustainedFramesRequired: 2,
    muteMicWhileSpeaking: false,
    speechEndBlankingMs: 380,
    toneEndBlankingMs: 650,
    speakerOutputSubtractionGain: 0.78,
    echoDetectThreshold: 0.028,
    echoDuckStep: 0.08,
    minSpeakerVolume: 0.4,
    bargeInCooldownMs: 550,
  },
  earpods: {
    mode: "earpods",
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    sidetoneEnabled: false,
    monitoringGain: 0,
    bargeInThreshold: 0.055,
    sustainedFramesRequired: 2,
    muteMicWhileSpeaking: false,
    speechEndBlankingMs: 420,
    toneEndBlankingMs: 750,
    speakerOutputSubtractionGain: 0.92,
    echoDetectThreshold: 0.032,
    echoDuckStep: 0.1,
    minSpeakerVolume: 0.35,
    bargeInCooldownMs: 550,
  },
};

export const HEADSET_OR_BLUETOOTH_DEVICE_RE =
  /airpods|earpods|earphones?|bluetooth|headset|headphone|buds|hands-free|wireless\s+audio/i;

export interface AudioDeviceDescriptor {
  kind?: string;
  label?: string;
}

/**
 * Automatically selects EarPods vs Phone Speaker mode from connected audio devices.
 * Always defaults to EarPods mode if enumeration fails, is unsupported, or exposes no labels.
 */
export function detectAudioRouteModeFromDevices(
  devices: AudioDeviceDescriptor[] | null | undefined,
  detectionFailed = false
): { mode: AudioRouteMode; reason: string; matchedLabels: string[] } {
  if (detectionFailed || !Array.isArray(devices) || devices.length === 0) {
    return {
      mode: "earpods",
      reason: "detection_unavailable_default_earpods",
      matchedLabels: [],
    };
  }
  const audioDevices = devices.filter(
    (d) => d && (d.kind === "audioinput" || d.kind === "audiooutput")
  );
  if (audioDevices.length === 0) {
    return {
      mode: "earpods",
      reason: "no_audio_devices_default_earpods",
      matchedLabels: [],
    };
  }
  const labeled = audioDevices.filter(
    (d) => typeof d.label === "string" && d.label.trim().length > 0
  );
  if (labeled.length === 0) {
    return {
      mode: "earpods",
      reason: "labels_hidden_default_earpods",
      matchedLabels: [],
    };
  }
  const matchedLabels = labeled
    .filter((d) => HEADSET_OR_BLUETOOTH_DEVICE_RE.test(String(d.label || "")))
    .map((d) => String(d.label || "").trim());
  if (matchedLabels.length > 0) {
    return {
      mode: "earpods",
      reason: "headset_or_bluetooth_detected",
      matchedLabels,
    };
  }
  return {
    mode: "phone_speaker",
    reason: "speaker_only_detected",
    matchedLabels: [],
  };
}

export function getAudioEchoProfile(earpodsModeActive: boolean): AudioEchoProfile {
  return earpodsModeActive ? AUDIO_ECHO_PROFILES.earpods : AUDIO_ECHO_PROFILES.phone_speaker;
}

export interface EchoStepInput {
  mode: AudioRouteMode;
  rawMicRms: number;
  speakerRefRms: number;
  isSpeaking: boolean;
  isMediaPlaying?: boolean;
  systemBeepingNow: boolean;
  nowMs: number;
  beepBlankingUntilMs: number;
  lastSpeechEndedAtMs: number;
  lastMediaEndedAtMs?: number;
  lastBargeInAtMs: number;
  consecutiveLoudFrames: number;
  currentSpeakerVolume: number;
  loudDurationMs?: number;
  minLoudDurationMs?: number;
}

export interface EchoStepResult {
  residualRms: number;
  inBlankingWindow: boolean;
  echoDetected: boolean;
  micIgnored: boolean;
  nextSpeakerVolume: number;
  nextConsecutiveLoudFrames: number;
  shouldInterrupt: boolean;
  shouldStopSpeech: boolean;
  shouldSwitchToListening: boolean;
}

/**
 * Pure VAD/echo evaluation step applied before barge-in detection.
 * Subtracts speaker output reference from raw mic RMS, enforces mode-specific
 * blanking windows, ducks speaker volume on detected echo without stopping
 * speech, and requires sustained loud human input to interrupt in EarPod mode.
 */
export function evaluateEchoStep(input: EchoStepInput): EchoStepResult {
  const profile = AUDIO_ECHO_PROFILES[input.mode];
  const rawMic = Math.max(0, Number.isFinite(input.rawMicRms) ? input.rawMicRms : 0);
  const refRms = Math.max(0, Number.isFinite(input.speakerRefRms) ? input.speakerRefRms : 0);
  const subtracted = refRms * profile.speakerOutputSubtractionGain;
  const residualRms = Math.max(0, rawMic - subtracted);

  const inMediaBlanking =
    Boolean(input.lastMediaEndedAtMs && input.lastMediaEndedAtMs > 0 && input.nowMs - input.lastMediaEndedAtMs < 900);

  const inBlankingWindow =
    input.systemBeepingNow ||
    input.nowMs < input.beepBlankingUntilMs ||
    inMediaBlanking ||
    (input.lastSpeechEndedAtMs > 0 && input.nowMs - input.lastSpeechEndedAtMs < profile.speechEndBlankingMs);

  // Never interrupt active music/video playback from raw mic energy alone (speaker output mimics speech)
  if (input.isMediaPlaying) {
    return {
      residualRms,
      inBlankingWindow: true,
      echoDetected: rawMic > 0.015,
      micIgnored: true,
      nextSpeakerVolume: input.currentSpeakerVolume,
      nextConsecutiveLoudFrames: 0,
      shouldInterrupt: false,
      shouldStopSpeech: false,
      shouldSwitchToListening: false,
    };
  }

  if (inBlankingWindow) {
    return {
      residualRms,
      inBlankingWindow: true,
      echoDetected: false,
      micIgnored: true,
      nextSpeakerVolume: input.currentSpeakerVolume,
      nextConsecutiveLoudFrames: 0,
      shouldInterrupt: false,
      shouldStopSpeech: false,
      shouldSwitchToListening: false,
    };
  }

  if (!input.isSpeaking) {
    return {
      residualRms,
      inBlankingWindow: false,
      echoDetected: false,
      micIgnored: false,
      nextSpeakerVolume: input.currentSpeakerVolume,
      nextConsecutiveLoudFrames: 0,
      shouldInterrupt: false,
      shouldStopSpeech: false,
      shouldSwitchToListening: false,
    };
  }

  const exceedsHumanThreshold = residualRms >= profile.bargeInThreshold;
  const nextConsecutiveLoudFrames = exceedsHumanThreshold
    ? input.consecutiveLoudFrames + 1
    : 0;
  const cooldownElapsed = input.nowMs - input.lastBargeInAtMs > profile.bargeInCooldownMs;
  const durationSatisfied =
    typeof input.minLoudDurationMs === "number" && input.minLoudDurationMs > 0
      ? (input.loudDurationMs ?? 0) >= input.minLoudDurationMs
      : true;

  if (
    exceedsHumanThreshold &&
    nextConsecutiveLoudFrames >= profile.sustainedFramesRequired &&
    durationSatisfied &&
    cooldownElapsed
  ) {
    return {
      residualRms,
      inBlankingWindow: false,
      echoDetected: false,
      micIgnored: false,
      nextSpeakerVolume: input.currentSpeakerVolume,
      nextConsecutiveLoudFrames: 0,
      shouldInterrupt: true,
      shouldStopSpeech: true,
      shouldSwitchToListening: true,
    };
  }

  const echoDetected =
    !exceedsHumanThreshold &&
    (rawMic >= profile.echoDetectThreshold || subtracted >= profile.echoDetectThreshold) &&
    rawMic > 0.015;
  const nextSpeakerVolume = echoDetected
    ? Math.max(profile.minSpeakerVolume, Number((input.currentSpeakerVolume - profile.echoDuckStep).toFixed(3)))
    : input.currentSpeakerVolume;

  return {
    residualRms,
    inBlankingWindow: false,
    echoDetected,
    micIgnored: profile.muteMicWhileSpeaking && !exceedsHumanThreshold,
    nextSpeakerVolume,
    nextConsecutiveLoudFrames,
    shouldInterrupt: false,
    shouldStopSpeech: false,
    shouldSwitchToListening: false,
  };
}
