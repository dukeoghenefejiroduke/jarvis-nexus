import React, { useEffect, useRef, useState } from "react";

export interface DesignPrimitiveSpec {
  id?: string;
  label?: string;
  shape?: "box" | "sphere" | "cylinder" | "cone" | "torus" | string;
  position?: [number, number, number];
  scale?: [number, number, number];
  color?: string;
}

export interface DesignSceneStateSpec {
  scene_id: string;
  title: string;
  object_type: string;
  dimensions: Record<string, unknown>;
  color?: string;
  primitives: DesignPrimitiveSpec[];
  code?: string;
  framework?: string;
  filename?: string;
  version: number;
  updated_at?: string;
}

export interface InlineDesignPreviewProps {
  scene: DesignSceneStateSpec;
  onExport?: (format: "py" | "stl" | "scad", scene: DesignSceneStateSpec) => void;
}

/**
 * Interactive In-Chat 3D Design Viewport.
 * Renders a live interactive canvas preview card first, updating in place
 * whenever `scene.version` increments, while keeping raw OpenSCAD/code export
 * neatly collapsed inside an expandable <details> toggle.
 */
export const InlineDesignPreview: React.FC<InlineDesignPreviewProps> = ({
  scene,
  onExport,
}) => {
  const [autoRotate, setAutoRotate] = useState(true);
  const [wireframe, setWireframe] = useState(false);
  const [yaw, setYaw] = useState(0.5);
  const [pitch, setPitch] = useState(0.35);
  const draggingRef = useRef(false);
  const lastPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!autoRotate) return;
    let frame = 0;
    const tick = () => {
      if (!draggingRef.current) {
        setYaw((y) => (y + 0.012) % (Math.PI * 2));
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [autoRotate]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Dark blueprint backdrop
    const grad = ctx.createRadialGradient(w / 2, h / 2, 18, w / 2, h / 2, w * 0.65);
    grad.addColorStop(0, "rgba(24, 52, 74, 0.92)");
    grad.addColorStop(1, "rgba(7, 13, 22, 0.98)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Subtle ground grid
    ctx.strokeStyle = "rgba(56, 189, 248, 0.14)";
    ctx.lineWidth = 1;
    for (let x = 24; x < w; x += 28) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let y = 24; y < h; y += 28) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    // Project simple 3D bounding box / primitives with yaw & pitch
    const cx = w / 2;
    const cy = h / 2 + 8;
    const scale = 58;
    const dimW = Number(scene.dimensions.width ?? 1.4) || 1.4;
    const dimH = Number(scene.dimensions.height ?? 1.0) || 1.0;
    const dimD = Number(scene.dimensions.depth ?? 1.2) || 1.2;
    const maxDim = Math.max(dimW, dimH, dimD, 0.1);
    const nx = (dimW / maxDim) * 1.1;
    const ny = (dimH / maxDim) * 1.1;
    const nz = (dimD / maxDim) * 1.1;

    const project = (x: number, y: number, z: number): [number, number] => {
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      const rx = x * cosY - z * sinY;
      const rz = x * sinY + z * cosY;
      const cosP = Math.cos(pitch);
      const sinP = Math.sin(pitch);
      const ry = y * cosP - rz * sinP;
      const dz = y * sinP + rz * cosP + 4.2;
      const factor = scale * (3.2 / Math.max(0.8, dz));
      return [cx + rx * factor, cy - ry * factor];
    };

    const verts: Array<[number, number, number]> = [
      [-nx, -ny, -nz],
      [nx, -ny, -nz],
      [nx, ny, -nz],
      [-nx, ny, -nz],
      [-nx, -ny, nz],
      [nx, -ny, nz],
      [nx, ny, nz],
      [-nx, ny, nz],
    ];
    const pts = verts.map(([x, y, z]) => project(x, y, z));
    const edges: Array<[number, number]> = [
      [0, 1], [1, 2], [2, 3], [3, 0],
      [4, 5], [5, 6], [6, 7], [7, 4],
      [0, 4], [1, 5], [2, 6], [3, 7],
    ];

    const accent = scene.color === "red"
      ? "#f87171"
      : scene.color === "gold" || scene.color === "amber"
        ? "#fbbf24"
        : scene.color === "green"
          ? "#34d399"
          : "#38bdf8";

    if (!wireframe) {
      const faces: Array<[number, number, number, number]> = [
        [0, 1, 2, 3],
        [4, 5, 6, 7],
        [0, 1, 5, 4],
        [2, 3, 7, 6],
      ];
      ctx.fillStyle = `${accent}24`;
      for (const f of faces) {
        ctx.beginPath();
        ctx.moveTo(pts[f[0]][0], pts[f[0]][1]);
        ctx.lineTo(pts[f[1]][0], pts[f[1]][1]);
        ctx.lineTo(pts[f[2]][0], pts[f[2]][1]);
        ctx.lineTo(pts[f[3]][0], pts[f[3]][1]);
        ctx.closePath();
        ctx.fill();
      }
    }

    ctx.strokeStyle = accent;
    ctx.lineWidth = wireframe ? 1.5 : 2;
    for (const [a, b] of edges) {
      ctx.beginPath();
      ctx.moveTo(pts[a][0], pts[a][1]);
      ctx.lineTo(pts[b][0], pts[b][1]);
      ctx.stroke();
    }

    // Label overlay
    ctx.fillStyle = "rgba(226, 232, 240, 0.9)";
    ctx.font = "11px monospace";
    ctx.fillText(
      `${scene.object_type} · v${scene.version} (${scene.primitives.length || 1} part${scene.primitives.length === 1 ? "" : "s"})`,
      12,
      h - 12
    );
  }, [scene, yaw, pitch, wireframe]);

  return (
    <div
      className="inline-3d-design-card"
      data-scene-id={scene.scene_id}
      data-scene-version={scene.version}
    >
      <div className="inline-3d-header">
        <strong>{scene.title}</strong>
        <span>v{scene.version}</span>
      </div>
      <canvas
        ref={canvasRef}
        width={420}
        height={240}
        style={{ width: "100%", height: "240px", cursor: "grab", borderRadius: "10px" }}
        onPointerDown={(e) => {
          draggingRef.current = true;
          lastPosRef.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerMove={(e) => {
          if (!draggingRef.current) return;
          const dx = e.clientX - lastPosRef.current.x;
          const dy = e.clientY - lastPosRef.current.y;
          lastPosRef.current = { x: e.clientX, y: e.clientY };
          setYaw((y) => y + dx * 0.01);
          setPitch((p) => Math.max(-1.2, Math.min(1.2, p + dy * 0.01)));
        }}
        onPointerUp={() => {
          draggingRef.current = false;
        }}
        onPointerLeave={() => {
          draggingRef.current = false;
        }}
      />
      <div className="inline-3d-controls">
        <button type="button" onClick={() => setAutoRotate((v) => !v)}>
          {autoRotate ? "Pause Orbit" : "Orbit"}
        </button>
        <button type="button" onClick={() => setWireframe((v) => !v)}>
          {wireframe ? "Solid" : "Wireframe"}
        </button>
        <button
          type="button"
          onClick={() => {
            setYaw(0.5);
            setPitch(0.35);
          }}
        >
          Reset
        </button>
      </div>
      {scene.code ? (
        <details className="inline-3d-export-details">
          <summary>OpenSCAD / Code & Export (.py / .stl)</summary>
          <div className="inline-3d-export-actions">
            <button type="button" onClick={() => onExport?.("py", scene)}>
              Export .py
            </button>
            <button type="button" onClick={() => onExport?.("stl", scene)}>
              Export .stl
            </button>
            <button type="button" onClick={() => onExport?.("scad", scene)}>
              Export .scad
            </button>
          </div>
          <pre>{scene.code}</pre>
        </details>
      ) : null}
    </div>
  );
};

export default InlineDesignPreview;
