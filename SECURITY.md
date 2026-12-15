# Security Policy — V.I.S.I.O.N. Mindscape

This project controls **ONLY** devices and accounts the user owns and has connected with explicit permission. No hacking, no spying, no impersonation, no tracking without consent, and no weapons.

## Security Architecture & Safeguards

1. **J.O.C.A.S.T.A. Fail-Closed Safety Gate (`src/agent.ts`)**:
   - Every single-turn prompt and every item in multi-step batches is screened before specialist routing or tool execution.
   - Blocks unauthorized hacking, account/login bypass, tracking or spying on others, police/government database queries, voice cloning/deepfakes, impersonation, physical break-ins, and weaponization/drone attack scripts.
   - Records every safety refusal decision in `AuditManager` (`logs/audit.json`).
2. **Single-Owner Authentication & Cross-Device Binding (`src/mongoPersistence.ts`, `src/wsBridge.ts`)**:
   - Single locked owner profile (`owner_primary`, default **Duke**).
   - Optional owner PIN hashed with per-user random salt using `crypto.scryptSync` and timing-safe comparison (`crypto.timingSafeEqual`).
   - HMAC-SHA256 Bearer tokens held exclusively in volatile JavaScript memory on the client (never stored in `localStorage`).
   - Cross-device commands (`camera_on`, `camera_off`, `lock`, `find_ring`, `mute`, `show`) dispatch only to the owner's bound active WebSocket session, require explicit confirmation for camera and lock actions, and never fabricate execution when a target device is offline (`"<Device> offline, Sir. I did not <action> it."`).
3. **SSRF, Path Traversal, NoSQL & Sandbox Isolation (`src/webAndSelfHeal.ts`, `src/fileManager.ts`, `src/mongoPersistence.ts`, `src/mindscape.ts`)**:
   - Outbound HTTP fetches pass through `validateSafePublicUrl` blocking loopback, link-local, metadata endpoints, and RFC 1918/private CIDRs.
   - Workspace I/O is restricted to sandboxed root extensions via `FileManager`.
   - MongoDB inputs are checked with `assertSafeMongoValue` to prevent `$`-operator and prototype pollution injection.
   - Dynamic JavaScript tests execute strictly inside isolated `node:vm` contexts.
4. **AES-256-GCM Secret Vault & Redaction (`src/mindscape.ts`, `src/security.ts`)**:
   - API keys remain server-side; response logs and audit entries redact credential patterns automatically.

## Reporting a Vulnerability

If you discover a security concern, please open a private security advisory in the repository or contact the project maintainer directly without sharing real credentials, tokens, or sensitive personal data in public issues.
