// Each outline is clockwise in screen coordinates. Inner contours run the
// opposite way so the bevels and the inside walls face the counters.
type Point = { x: number; y: number };
type Vertex = Point & { z: number };
const contours = {
  S: ["3,0 14,0 14,4 4,4 4,8 11,8 14,11 14,17 11,20 0,20 0,16 10,16 10,12 3,12 0,9 0,3"],
  A: ["4,0 10,0 15,20 10.5,20 9.5,16 4.5,16 3.5,20 -1,20", "7,4 5,12 9,12"],
  Y: ["0,0 4.5,0 7,7 9.5,0 14,0 9,12 9,20 5,20 5,12"],
  C: ["3,0 14,0 14,4 4,4 4,16 14,16 14,20 3,20 0,17 0,3"],
  O: ["3,0 11,0 14,3 14,17 11,20 3,20 0,17 0,3", "4,4 4,16 10,16 10,4"],
  D: ["0,0 10,0 14,4 14,16 10,20 0,20", "4,4 4,16 8.5,16 10,14.5 10,5.5 8.5,4"],
  E: ["0,0 14,0 14,4 4,4 4,8 12,8 12,12 4,12 4,16 14,16 14,20 0,20"],
};
export const brand = "SAYACODE";
export const width = 172;
export const height = 40;
const step = 1.25;
export const rows = height / step;

type Face = { edges: Vertex[][]; surface: "front" | "rim" | "wall"; light: number };
function mesh(letter: keyof typeof contours): Face[] {
  const faces: Face[] = [];
  const front = contours[letter].map((path) => {
    const points = path.split(" ").map((pair) => {
      const [x, y] = pair.split(",").map(Number);
      return { x: x! - 7, y: y! - 10, z: 4 };
    });
    const count = points.length;
    const normals = points.map((p, i) => {
      const next = points[(i + 1) % count]!;
      const dx = next.x - p.x,
        dy = next.y - p.y;
      const length = Math.hypot(dx, dy);
      return { x: dy / length, y: -dx / length };
    });
    // Offset adjacent edges inward to chamfer the front.
    const inset = points.map((p, i) => {
      const a = normals[(i + count - 1) % count]!,
        b = normals[i]!;
      const scale = 0.72 / Math.max(0.5, 1 + a.x * b.x + a.y * b.y);
      return { x: p.x - (a.x + b.x) * scale, y: p.y - (a.y + b.y) * scale, z: 5 };
    });
    points.forEach((p, i) => {
      const j = (i + 1) % count;
      const q = points[j]!;
      const normal = normals[i]!;
      const light = -normal.x * 0.48 - normal.y * 0.82;
      faces.push(
        { edges: [[p, q, { ...q, z: -5 }, { ...p, z: -5 }]], surface: "wall", light },
        { edges: [[p, q, inset[j]!, inset[i]!]], surface: "rim", light },
      );
    });
    return inset;
  });
  faces.push({ edges: front, surface: "front", light: 1 });
  return faces;
}
const letters = Array.from(brand, (letter) => mesh(letter as keyof typeof contours));

export type Pose = { yaw: number; pitch: number; wave: number; origin: number };
export const rest: Pose = { yaw: -0.255, pitch: 0.42, wave: 0, origin: 0.5 };

export function createGrid() {
  return {
    depth: new Float32Array(width * rows),
    shade: new Uint8Array(width * rows),
    glyph: new Uint8Array(width * rows),
  };
}
type Grid = ReturnType<typeof createGrid>;

// Rasterize projected faces at character resolution. Pairing intersections
// handles concave outlines and cutouts. The depth test hides occluded walls.
function paint(grid: Grid, face: Face, project: (point: Vertex) => Vertex, pose: Pose) {
  const edges = face.edges.map((loop) => loop.map(project));
  const vertices = edges.flat();
  const start = Math.max(0, Math.ceil(Math.min(...vertices.map((p) => p.y))));
  const end = Math.min(rows, Math.ceil(Math.max(...vertices.map((p) => p.y))));
  for (let y = start; y < end; y++) {
    const hits: { x: number; z: number }[] = [];
    for (const loop of edges) {
      let prev = loop[loop.length - 1]!;
      for (const p of loop) {
        if (prev.y > y !== p.y > y) {
          const t = (y - prev.y) / (p.y - prev.y);
          hits.push({ x: prev.x + t * (p.x - prev.x), z: prev.z + t * (p.z - prev.z) });
        }
        prev = p;
      }
    }
    hits.sort((a, b) => a.x - b.x);
    for (let i = 1; i < hits.length; i += 2) {
      const a = hits[i - 1]!,
        b = hits[i]!;
      for (let x = Math.max(0, Math.ceil(a.x)); x < Math.min(b.x, width); x++) {
        const index = y * width + x;
        const z = a.z + ((b.z - a.z) * (x - a.x)) / (b.x - a.x);
        if (grid.depth[index]! >= z) continue;
        grid.depth[index] = z;
        const code = (x * 17 + y * 7) % 11;
        const distance = Math.hypot(x - pose.origin * width, (y - rows / 2) * step);
        const glint = pose.wave > 0 && Math.abs(distance - pose.wave * width * 1.3) < 4;
        if (face.surface === "front") {
          grid.shade[index] = glint ? 6 : y < 11 ? 4 : y < 16 ? 3 : 2;
          grid.glyph[index] = glint ? 42 : "##%@@8%#&$@".charCodeAt(code);
        } else if (face.surface === "rim") {
          grid.shade[index] = glint ? 6 : face.light > 0 ? 5 : 2;
          grid.glyph[index] = face.light > 0 ? 35 : 64;
        } else {
          grid.shade[index] = face.light > 0 ? 2 : face.light < -0.65 ? 0 : 1;
          grid.glyph[index] = face.light < -0.65 ? "##8%##%8###".charCodeAt(code) : 47;
        }
      }
    }
  }
}

export function renderWord(grid: Grid, pose: Pose) {
  grid.depth.fill(-Infinity);
  grid.glyph.fill(0);
  const { yaw, pitch, wave, origin } = pose;
  const cy = Math.cos(yaw),
    sy = Math.sin(yaw);
  letters.forEach((faces, i) => {
    const center = (i - 3.5) * 20.5;
    const delay = Math.abs((i + 0.5) / letters.length - origin) * 0.48;
    const t = Math.min(1, Math.max(0, (wave - delay) / 0.52));
    const lift = Math.sin(Math.PI * t) ** 2;
    const cx = Math.cos(pitch - lift * 0.46),
      sx = Math.sin(pitch - lift * 0.46);
    const project = ({ x, y, z }: Vertex) => {
      const depth = y * sx + z * cx;
      const viewZ = depth * cy - (x + center) * sy;
      const perspective = 540 / (540 - viewZ);
      return {
        x: width / 2 - 0.5 + ((x + center) * cy + depth * sy) * perspective,
        y: rows / 2 - 0.5 + ((y * cx - z * sx - lift * 5.4) * perspective) / step,
        z: viewZ,
      };
    };
    for (const face of faces) paint(grid, face, project, pose);
  });
}
