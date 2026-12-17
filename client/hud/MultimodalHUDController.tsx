import { FilesetResolver, HandLandmarker } from "@mediapipe/tasks-vision";
import React, { useCallback, useEffect, useRef, useState } from "react";

export interface Point3D {
  x: number;
  y: number;
  z?: number;
}

export type SpatialGestureKind = "pinch_zoom" | "open_orbit" | "idle";
export type ProjectionStyleMode = "STANDARD_3D" | "PEPPERS_GHOST_4WAY";
export type HologramModeName =
  | "EARTH_GLOBE"
  | "IMAGE_TO_3D_MESH"
  | "PROCEDURAL_3D_CAD"
  | "TELEMETRY_TOPOLOGY"
  | "AI_CORE";

export interface GestureCameraDelta {
  gesture: SpatialGestureKind;
  deltaYaw: number;
  deltaPitch: number;
  deltaZoom: number;
  pinchDistance: number;
  wrist: Point3D | null;
}

export interface PendingConfirmationBannerState {
  confirmationId: string;
  appName: string;
  action: string;
  gatekeeper?: string;
}

export interface MultimodalHUDControllerProps {
  selectedAI?: string;
  activeEngine?: string;
  hologramMode?: HologramModeName;
  projectionStyle?: ProjectionStyleMode;
  coreBrainOnline?: boolean;
  coreBrainMode?: string;
  sqliteTurnCount?: number;
  hubConnected?: boolean;
  wearableConnected?: boolean;
  pendingConfirmation?: PendingConfirmationBannerState | null;
  onProjectionStyleChange?: (nextStyle: ProjectionStyleMode) => void;
  onCameraDelta?: (delta: GestureCameraDelta) => void;
  onVoiceTranscriptSubmit?: (text: string) => void | Promise<void>;
  onResolvePendingConfirmation?: (
    confirmationId: string,
    approved: boolean
  ) => void | Promise<void>;
}

const PINCH_THRESHOLD = 0.065;

export function computeNormalizedPinchDistance(landmarks: readonly Point3D[]): number {
  if (!Array.isArray(landmarks) || landmarks.length < 9) {
    return Number.POSITIVE_INFINITY;
  }
  const thumbTip = landmarks[4];
  const indexTip = landmarks[8];
  const dx = thumbTip.x - indexTip.x;
  const dy = thumbTip.y - indexTip.y;
  const dz = (thumbTip.z ?? 0) - (indexTip.z ?? 0);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

export function isHandOpenPose(landmarks: readonly Point3D[]): boolean {
  if (!Array.isArray(landmarks) || landmarks.length < 21) {
    return false;
  }
  const wrist = landmarks[0];
  const distToWrist = (pt: Point3D) =>
    Math.hypot(pt.x - wrist.x, pt.y - wrist.y);
  const indexExtended = distToWrist(landmarks[8]) > distToWrist(landmarks[6]) * 1.05;
  const middleExtended = distToWrist(landmarks[12]) > distToWrist(landmarks[10]) * 1.05;
  const ringExtended = distToWrist(landmarks[16]) > distToWrist(landmarks[14]) * 1.05;
  const pinkyExtended = distToWrist(landmarks[20]) > distToWrist(landmarks[18]) * 1.05;
  return (
    [indexExtended, middleExtended, ringExtended, pinkyExtended].filter(Boolean)
      .length >= 3
  );
}

export function mapHandGestureToOrbitZoom(input: {
  landmarks: readonly Point3D[];
  previousWrist?: Point3D | null;
  previousPinchDistance?: number | null;
}): GestureCameraDelta {
  const { landmarks, previousWrist, previousPinchDistance } = input;
  if (!Array.isArray(landmarks) || landmarks.length < 21) {
    return {
      gesture: "idle",
      deltaYaw: 0,
      deltaPitch: 0,
      deltaZoom: 0,
      pinchDistance: Number.POSITIVE_INFINITY,
      wrist: null,
    };
  }

  const wrist = landmarks[0];
  const pinchDistance = computeNormalizedPinchDistance(landmarks);

  if (pinchDistance <= PINCH_THRESHOLD) {
    const prev =
      typeof previousPinchDistance === "number" &&
      Number.isFinite(previousPinchDistance)
        ? previousPinchDistance
        : pinchDistance;
    const rawDelta = (prev - pinchDistance) * 8.5;
    const clampedZoom = Math.max(-0.45, Math.min(0.45, rawDelta));
    return {
      gesture: "pinch_zoom",
      deltaYaw: 0,
      deltaPitch: 0,
      deltaZoom: clampedZoom,
      pinchDistance,
      wrist,
    };
  }

  if (isHandOpenPose(landmarks)) {
    const deltaYaw = previousWrist ? (wrist.x - previousWrist.x) * -4.2 : 0;
    const deltaPitch = previousWrist ? (wrist.y - previousWrist.y) * 2.8 : 0;
    return {
      gesture: "open_orbit",
      deltaYaw: Math.max(-0.25, Math.min(0.25, deltaYaw)),
      deltaPitch: Math.max(-0.18, Math.min(0.18, deltaPitch)),
      deltaZoom: 0,
      pinchDistance,
      wrist,
    };
  }

  return {
    gesture: "idle",
    deltaYaw: 0,
    deltaPitch: 0,
    deltaZoom: 0,
    pinchDistance,
    wrist,
  };
}

export function normalizeVoiceTranscriptForChat(transcript: string): {
  submitText: string;
  isEmpty: boolean;
  targetRoute: "/api/chat";
} {
  const cleaned = String(transcript || "").replace(/\s+/g, " ").trim();
  return {
    submitText: cleaned,
    isEmpty: cleaned.length === 0,
    targetRoute: "/api/chat",
  };
}

export const MultimodalHUDController: React.FC<MultimodalHUDControllerProps> = ({
  selectedAI = "V.I.S.I.O.N.",
  activeEngine = "Core",
  hologramMode = "EARTH_GLOBE",
  projectionStyle = "STANDARD_3D",
  coreBrainOnline = false,
  coreBrainMode = "Local Deterministic Fallback",
  sqliteTurnCount = 0,
  hubConnected = false,
  wearableConnected = false,
  pendingConfirmation = null,
  onProjectionStyleChange,
  onCameraDelta,
  onVoiceTranscriptSubmit,
  onResolvePendingConfirmation,
}) => {
  const [handTrackingEnabled, setHandTrackingEnabled] = useState(false);
  const [controlModeLabel, setControlModeLabel] = useState<string>(
    "OrbitControls (Mouse/Touch)"
  );
  const [voiceActive, setVoiceActive] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState<string>("Voice Ready");

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const handLandmarkerRef = useRef<HandLandmarker | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number>(0);
  const prevWristRef = useRef<Point3D | null>(null);
  const prevPinchRef = useRef<number | null>(null);

  const stopHandTracking = useCallback((reason?: string) => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop();
      }
      mediaStreamRef.current = null;
    }
    if (handLandmarkerRef.current) {
      try {
        handLandmarkerRef.current.close();
      } catch {
        // ignore close failure
      }
      handLandmarkerRef.current = null;
    }
    prevWristRef.current = null;
    prevPinchRef.current = null;
    setHandTrackingEnabled(false);
    setControlModeLabel(reason || "OrbitControls (Mouse/Touch)");
  }, []);

  useEffect(() => {
    return () => {
      stopHandTracking();
    };
  }, [stopHandTracking]);

  const toggleHandTracking = useCallback(async () => {
    if (handTrackingEnabled) {
      stopHandTracking("OrbitControls (Mouse/Touch)");
      return;
    }
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== "function"
    ) {
      setControlModeLabel("OrbitControls Fallback (No Webcam)");
      return;
    }
    try {
      setControlModeLabel("Initializing HandLandmarker...");
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: 320, height: 240, facingMode: "user" },
      });
      mediaStreamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }

      const vision = await FilesetResolver.forVisionTasks(
        "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22/wasm"
      );
      const landmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath:
            "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
        },
        numHands: 1,
        runningMode: "VIDEO",
      });
      handLandmarkerRef.current = landmarker;
      setHandTrackingEnabled(true);
      setControlModeLabel("Hand Track Active (Pinch Zoom / Open Orbit)");

      let lastTs = -1;
      const detectLoop = () => {
        if (!handLandmarkerRef.current || !videoRef.current) return;
        const vid = videoRef.current;
        if (vid.readyState >= 2 && vid.currentTime !== lastTs) {
          lastTs = vid.currentTime;
          const result = handLandmarkerRef.current.detectForVideo(
            vid,
            performance.now()
          );
          const hand = result?.landmarks?.[0];
          if (hand && hand.length >= 21) {
            const delta = mapHandGestureToOrbitZoom({
              landmarks: hand,
              previousWrist: prevWristRef.current,
              previousPinchDistance: prevPinchRef.current,
            });
            prevWristRef.current = delta.wrist;
            prevPinchRef.current =
              delta.gesture === "pinch_zoom" ? delta.pinchDistance : null;
            if (delta.gesture !== "idle") {
              onCameraDelta?.(delta);
            }
          } else {
            prevWristRef.current = null;
            prevPinchRef.current = null;
          }
        }
        rafRef.current = requestAnimationFrame(detectLoop);
      };
      rafRef.current = requestAnimationFrame(detectLoop);
    } catch {
      stopHandTracking("OrbitControls Fallback (Camera/WASM Unavailable)");
    }
  }, [handTrackingEnabled, onCameraDelta, stopHandTracking]);

  const submitVoiceText = useCallback(
    async (rawText: string) => {
      const normalized = normalizeVoiceTranscriptForChat(rawText);
      if (normalized.isEmpty) return;
      if (onVoiceTranscriptSubmit) {
        await onVoiceTranscriptSubmit(normalized.submitText);
        return;
      }
      await fetch(normalized.targetRoute, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: normalized.submitText, voice_mode: true }),
      });
    },
    [onVoiceTranscriptSubmit]
  );

  const toggleVoiceCapture = useCallback(async () => {
    if (voiceActive) {
      setVoiceActive(false);
      setVoiceStatus("Voice Ready");
      return;
    }

    const win =
      typeof window !== "undefined"
        ? (window as unknown as {
            SpeechRecognition?: new () => {
              lang: string;
              continuous: boolean;
              interimResults: boolean;
              onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
              onerror: (() => void) | null;
              onend: (() => void) | null;
              start: () => void;
            };
            webkitSpeechRecognition?: new () => {
              lang: string;
              continuous: boolean;
              interimResults: boolean;
              onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
              onerror: (() => void) | null;
              onend: (() => void) | null;
              start: () => void;
            };
          })
        : null;
    const SpeechRec = win?.SpeechRecognition || win?.webkitSpeechRecognition;

    if (SpeechRec) {
      setVoiceActive(true);
      setVoiceStatus("Listening (Web Speech)...");
      const rec = new SpeechRec();
      rec.lang = "en-US";
      rec.continuous = false;
      rec.interimResults = false;
      rec.onresult = (ev) => {
        const transcript = ev.results?.[0]?.[0]?.transcript || "";
        setVoiceActive(false);
        setVoiceStatus("Transcript Captured");
        void submitVoiceText(transcript);
      };
      rec.onerror = () => {
        setVoiceActive(false);
        setVoiceStatus("Falling back to Whisper...");
      };
      rec.onend = () => {
        setVoiceActive(false);
      };
      rec.start();
      return;
    }

    if (
      typeof navigator !== "undefined" &&
      navigator.mediaDevices &&
      typeof MediaRecorder !== "undefined"
    ) {
      try {
        setVoiceActive(true);
        setVoiceStatus("Recording for /api/transcribe...");
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const recorder = new MediaRecorder(stream);
        const chunks: BlobPart[] = [];
        recorder.ondataavailable = (ev) => {
          if (ev.data.size > 0) chunks.push(ev.data);
        };
        recorder.onstop = async () => {
          stream.getTracks().forEach((t) => t.stop());
          setVoiceActive(false);
          const blob = new Blob(chunks, { type: "audio/webm" });
          const res = await fetch("/api/transcribe", {
            method: "POST",
            headers: { "Content-Type": "audio/webm" },
            body: blob,
          });
          const data = (await res.json()) as { ok?: boolean; text?: string };
          if (data.ok && data.text) {
            setVoiceStatus("Whisper Transcribed");
            await submitVoiceText(data.text);
          } else {
            setVoiceStatus("Voice Ready");
          }
        };
        recorder.start();
        setTimeout(() => {
          if (recorder.state === "recording") recorder.stop();
        }, 4200);
      } catch {
        setVoiceActive(false);
        setVoiceStatus("Microphone Unavailable");
      }
    }
  }, [submitVoiceText, voiceActive]);

  const nextProjection: ProjectionStyleMode =
    projectionStyle === "PEPPERS_GHOST_4WAY"
      ? "STANDARD_3D"
      : "PEPPERS_GHOST_4WAY";

  return (
    <aside
      aria-label="Synthezoid Multimodal HUD Overlay"
      className="pointer-events-auto flex flex-col gap-2 rounded-lg border border-slate-700/80 bg-slate-950/90 p-3 font-mono text-xs text-slate-100"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
        <div>
          <span className="text-[11px] uppercase tracking-wider text-amber-400">
            {selectedAI}
          </span>
          <span className="mx-1.5 text-slate-500">·</span>
          <span className="text-slate-300">{activeEngine} Engine</span>
        </div>
        <div className="tabular-nums text-[11px] text-slate-400">
          {hologramMode} · {sqliteTurnCount} SQLite turns
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 text-[11px]">
        <div className="rounded border border-slate-800 bg-slate-900/70 px-2.5 py-1.5">
          <div className="text-slate-400">Core Brain</div>
          <div className={coreBrainOnline ? "text-emerald-400" : "text-amber-300"}>
            {coreBrainOnline ? "Online" : "Offline Fallback"} · {coreBrainMode}
          </div>
        </div>
        <div className="rounded border border-slate-800 bg-slate-900/70 px-2.5 py-1.5">
          <div className="text-slate-400">Local Hub &amp; Wearable</div>
          <div className="text-slate-200">
            Hub: {hubConnected ? "Linked" : "Standby"} · Watch:{" "}
            {wearableConnected ? "Synced" : "Standby"}
          </div>
        </div>
        <div className="rounded border border-slate-800 bg-slate-900/70 px-2.5 py-1.5">
          <div className="text-slate-400">Spatial Navigation</div>
          <div className="text-slate-200">{controlModeLabel}</div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-1">
        <button
          type="button"
          onClick={() => onProjectionStyleChange?.(nextProjection)}
          className="rounded border border-cyan-500/50 bg-slate-900 px-2.5 py-1 text-[11px] text-cyan-200 hover:bg-slate-800"
        >
          {projectionStyle === "PEPPERS_GHOST_4WAY"
            ? "Switch to Standard 3D"
            : "Switch to Pepper's Ghost 4-Way"}
        </button>
        <button
          type="button"
          onClick={() => void toggleHandTracking()}
          aria-pressed={handTrackingEnabled}
          className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
        >
          {handTrackingEnabled ? "Hand Track: On" : "Hand Track: Off"}
        </button>
        <button
          type="button"
          onClick={() => void toggleVoiceCapture()}
          aria-pressed={voiceActive}
          className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
        >
          {voiceActive ? "Stop Voice" : voiceStatus}
        </button>
      </div>

      {pendingConfirmation && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded border border-amber-500/60 bg-amber-950/50 px-3 py-2 text-[11px] text-amber-100"
        >
          <span>
            {pendingConfirmation.gatekeeper || "K.E.V.I.N."} ASK_FIRST: Confirm{" "}
            <strong>{pendingConfirmation.appName}</strong> ({pendingConfirmation.action})?
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() =>
                void onResolvePendingConfirmation?.(
                  pendingConfirmation.confirmationId,
                  true
                )
              }
              className="rounded border border-emerald-500/60 bg-emerald-900/60 px-2 py-0.5 text-emerald-100"
            >
              Approve
            </button>
            <button
              type="button"
              onClick={() =>
                void onResolvePendingConfirmation?.(
                  pendingConfirmation.confirmationId,
                  false
                )
              }
              className="rounded border border-red-500/60 bg-red-900/60 px-2 py-0.5 text-red-100"
            >
              Deny
            </button>
          </div>
        </div>
      )}

      <video
        ref={videoRef}
        playsInline
        muted
        aria-hidden="true"
        className="hidden"
      />
    </aside>
  );
};

export default MultimodalHUDController;
