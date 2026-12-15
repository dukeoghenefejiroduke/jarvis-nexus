# Privacy Notice — V.I.S.I.O.N. Mindscape

This project controls **ONLY** devices and accounts the user owns and has connected with permission.

## Data Ownership & Zero Covert Surveillance

- **Single-Owner Control**: All memories, projects/builds, tasks, reminders, health vitals, connected apps, and bound device records belong solely to the verified owner profile (**Duke** by default).
- **Zero Face/Biometric Template Storage**: E.D.I.T.H. and visual workflows **do not** store facial recognition biometrics or face templates (`zero face data stored`). Biometric unlock delegates cleanly to the device OS / WebAuthn / Owner PIN.
- **Explicit Camera, Mic & Location Permissions**: Browser camera, microphone, Bluetooth audio (`enumerateDevices`), and geolocation run strictly when triggered or permitted by the user, and active MediaStream tracks stop immediately on torch-off, camera-stop, or voice-stop.
- **No Unconsented Third-Party Tracking**: Requests to track, spy on, impersonate, or query private accounts/messages/devices belonging to another person are refused fail-closed by J.O.C.A.S.T.A.
- **Non-Diagnostic Health Vitals**: Wellness metrics (heart rate, SpO2, steps, sleep, temperature) are informational summaries stored in the owner's local state/MongoDB instance and never constitute medical diagnosis.

## Storage & Synchronization

- **Server / Cloud**: When `MONGODB_URI` is configured, owner state and bound device metadata sync cleanly to MongoDB (`devices`, `mindscape_owner`). Without `MONGODB_URI`, data remains in local JSON files (`state/`).
- **Browser Offline Mirror**: The HUD mirrors chats, builds, reminders, tasks, and memories locally in browser `IndexedDB` (`MindscapeVaultDB`) for offline continuity without persisting Bearer session secrets to `localStorage`.
- **Connected Apps Transparency**: Any unlinked app or smart-home slot explicitly reports `Not connected, simulation only` and performs zero external network calls until explicitly connected by the owner.
