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
    bargeInThreshold: 0.055,
    sustainedFramesRequired: 1,
    muteMicWhileSpeaking: false,
    speechEndBlankingMs: 380,
    toneEndBlankingMs: 800,
    speakerOutputSubtractionGain: 0.35,
    echoDetectThreshold: 0.025,
    echoDuckStep: 0.05,
    minSpeakerVolume: 0.45,
    bargeInCooldownMs: 700,
  },
  earpods: {
    mode: "earpods",
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: false,
    sidetoneEnabled: false,
    monitoringGain: 0,
    bargeInThreshold: 0.18,
    sustainedFramesRequired: 5,
    muteMicWhileSpeaking: true,
    speechEndBlankingMs: 1150,
    toneEndBlankingMs: 1450,
    speakerOutputSubtractionGain: 0.95,
    echoDetectThreshold: 0.032,
    echoDuckStep: 0.12,
    minSpeakerVolume: 0.35,
    bargeInCooldownMs: 1400,
  },
};

export function getAudioEchoProfile(earpodsModeActive: boolean): AudioEchoProfile {
  return earpodsModeActive ? AUDIO_ECHO_PROFILES.earpods : AUDIO_ECHO_PROFILES.phone_speaker;
}

export interface EchoStepInput {
  mode: AudioRouteMode;
  rawMicRms: number;
  speakerRefRms: number;
  isSpeaking: boolean;
  systemBeepingNow: boolean;
  nowMs: number;
  beepBlankingUntilMs: number;
  lastSpeechEndedAtMs: number;
  lastBargeInAtMs: number;
  consecutiveLoudFrames: number;
  currentSpeakerVolume: number;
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

  const inBlankingWindow =
    input.systemBeepingNow ||
    input.nowMs < input.beepBlankingUntilMs ||
    (input.lastSpeechEndedAtMs > 0 && input.nowMs - input.lastSpeechEndedAtMs < profile.speechEndBlankingMs);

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

  if (exceedsHumanThreshold && nextConsecutiveLoudFrames >= profile.sustainedFramesRequired && cooldownElapsed) {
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
