import http from "node:http";

function postJson(url: string, payload: unknown): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(url);
    const data = JSON.stringify(payload);
    const req = http.request(
      {
        hostname: urlObj.hostname,
        port: urlObj.port,
        path: urlObj.pathname,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(data),
        },
      },
      (res) => {
        let raw = "";
        res.on("data", (chunk) => {
          raw += chunk;
        });
        res.on("end", () => {
          try {
            resolve({ status: res.statusCode || 500, body: JSON.parse(raw) });
          } catch {
            resolve({ status: res.statusCode || 500, body: raw });
          }
        });
      }
    );
    req.on("error", reject);
    req.write(data);
    req.end();
  });
}

function getJson(url: string): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(url);
    const req = http.request(
      {
        hostname: urlObj.hostname,
        port: urlObj.port,
        path: urlObj.pathname,
        method: "GET",
      },
      (res) => {
        let raw = "";
        res.on("data", (chunk) => {
          raw += chunk;
        });
        res.on("end", () => {
          try {
            resolve({ status: res.statusCode || 500, body: JSON.parse(raw) });
          } catch {
            resolve({ status: res.statusCode || 500, body: raw });
          }
        });
      }
    );
    req.on("error", reject);
    req.end();
  });
}

async function runSimulation() {
  const port = Number(process.env.PORT) || 3000;
  const baseUrl = `http://127.0.0.1:${port}`;

  console.log("==================================================");
  console.log("V.I.S.I.O.N. Mindscape — Live Field Simulation Harness");
  console.log(`Target Server: ${baseUrl}`);
  console.log("==================================================");

  try {
    console.log("\n[1/5] Checking server status & Core Brain memory...");
    const statusRes = await getJson(`${baseUrl}/api/status`);
    console.log("Server Status:", JSON.stringify(statusRes.body, null, 2));

    console.log("\n[2/5] Simulating Orbital Earth Recon Query (Otuoke, Bayelsa anchor)...");
    const chatEarth = await postJson(`${baseUrl}/api/chat`, {
      message: "Pin FUO Otuoke Bayelsa coordinates on the global globe",
      session_id: "sim_session_live",
      agent_id: "vision",
      projection_style: "PEPPERS_GHOST_4WAY",
    });
    console.log("E.D.I.T.H. / V.I.S.I.O.N. Earth Recon Response:", JSON.stringify(chatEarth.body, null, 2));

    console.log("\n[3/5] Simulating 2D Blueprint Extrusion & CAD Generation...");
    const chatCad = await postJson(`${baseUrl}/api/chat`, {
      message: "Design a 3D CAD dual-servo drone bracket 20cm wide",
      session_id: "sim_session_live",
      agent_id: "barf",
    });
    console.log("B.A.R.F. / GRIOT CAD Response:", JSON.stringify(chatCad.body, null, 2));

    console.log("\n[4/5] Simulating Zigbee/Matter Smart-Home Anomaly & Wearable SpO2 Vitals Spike...");
    const hubTele = await postJson(`${baseUrl}/api/hub/telemetry`, {
      hub_id: "workshop_pi5_hub",
      protocol: "matter",
      network_anomaly: true,
      packet_loss_pct: 35,
      devices: [
        { device_id: "relay_switch_01", label: "Main Power Relay", protocol: "zigbee", status: "online", anomaly_score: 0.91 },
      ],
    });
    console.log("Hub Telemetry Ingest Result:", JSON.stringify(hubTele.body, null, 2));

    const wearSync = await postJson(`${baseUrl}/api/wearable/sync`, {
      device_id: "operator_watch_earbuds",
      mode: "lte_wifi_standalone",
      heart_rate_bpm: 128,
      spo2_pct: 90,
      fatigue_score: 0.82,
    });
    console.log("Wearable Sync Ingest Result:", JSON.stringify(wearSync.body, null, 2));

    console.log("\n[5/5] Simulating K.E.V.I.N. MyApps ASK_FIRST Confirmation Gate...");
    await postJson(`${baseUrl}/api/myapps/permissions`, {
      app_id: "smart_thermostat",
      app_name: "Living Room Climate",
      access_level: "ASK_FIRST",
    });
    const gateExec = await postJson(`${baseUrl}/api/myapps/permissions/execute`, {
      app_id: "smart_thermostat",
      action: "set temperature 21C",
    });
    console.log("K.E.V.I.N. Gate Execution Response (HTTP 202 expected):", gateExec.status, JSON.stringify(gateExec.body, null, 2));

    const confId = (gateExec.body as { confirmation_id?: string })?.confirmation_id;
    if (confId) {
      console.log(`[+] Confirming pending action ID: ${confId}`);
      const confirmRes = await postJson(`${baseUrl}/api/myapps/permissions/confirm`, {
        confirmation_id: confId,
        approved: true,
      });
      console.log("K.E.V.I.N. Confirmation Approval Result:", JSON.stringify(confirmRes.body, null, 2));
    }

    console.log("\n==================================================");
    console.log("SUCCESS: All live ecosystem simulation steps completed!");
    console.log("==================================================");
  } catch (err) {
    console.error("[-] Simulation harness encountered an error (ensure server is running via npm start):", err);
    process.exit(1);
  }
}

void runSimulation();
