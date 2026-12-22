import { useEffect, useRef } from "react";
import { useI18n } from "../i18n";
import { brand, createGrid, width, height, rows, renderWord, rest, type Pose } from "./ascii";
import styles from "./Mark.module.css";

// Each depth band has two gradients: the light behind the characters and the ink.
const colors = [
  ["#11110f", "#232220", "#6a6963", "#7e7c74"],
  ["#383835", "#30302c", "#93918a", "#74716a"],
  ["#252522", "#343330", "#b8b6af", "#afaead"],
  ["#54534e", "#45443f", "#fdfdf8", "#deddd7"],
  ["#77766e", "#65645f", "#ffffff", "#f4f3ef"],
  ["#95948a", "#8b8981", "#ffffff", "#ffffff"],
  ["#b3431a", "#ea772d", "#fff5d6", "#fff7e4"],
] as const;

const darkColors = [
  ["#2a2a26", "#3d3d37", "#8a8980", "#9e9d93"],
  ["#4a4a44", "#40403a", "#b0aea6", "#95928a"],
  ["#373732", "#474641", "#d4d2ca", "#c7c5bd"],
  ["#63625b", "#54534d", "#fefef9", "#e6e5df"],
  ["#85847b", "#727168", "#ffffff", "#f5f4f0"],
  ["#a3a298", "#96958c", "#ffffff", "#ffffff"],
  ["#c74f20", "#f0853a", "#fff7e0", "#fff9eb"],
] as const;

function isDarkTheme(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.theme === "dark";
}

function reducedMotionPreferred(): boolean {
  if (typeof document !== "undefined") {
    const attr = document.documentElement.dataset.reducedMotion;
    if (attr === "reduce") return true;
    if (attr === "no-preference") return false;
  }
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

// Small particles moving on a tilted elliptical orbit behind the letters.
function drawSparks(ctx: CanvasRenderingContext2D, pose: Pose, dark: boolean) {
  if (!pose.wave) return;
  const phase = pose.yaw - rest.yaw + pose.wave * 2 * Math.PI;
  const light = Math.sin(pose.wave * Math.PI);
  for (let i = 0; i < 90; i++) {
    const angle = i * 2.4 + phase;
    const size = i % 19 === 0 ? 3.2 : i % 5 === 0 ? 2.2 : 1.65;
    const radius = 1 - ((i * 31) % 13) * 0.013;
    const x = width / 2 + Math.cos(angle) * 84 * radius;
    const y =
      height / 2 +
      Math.sin(angle) * 17 * radius +
      Math.cos(angle) * 4 +
      (pose.pitch - rest.pitch) * 6;
    if (Math.abs(y - height / 2) < 12 && Math.abs(x - width / 2) < 79) continue;
    ctx.fillStyle = i % 5 ? (dark ? "#b5b2a6" : "#524e43") : dark ? "#e88246" : "#cf612d";
    ctx.globalAlpha = light * (0.26 + (i % 7) * 0.08);
    ctx.font = "bold " + size + "px monospace";
    ctx.fillText(i % 19 === 0 ? "+" : i % 5 === 0 ? "*" : ".", x, y);
  }
  ctx.globalAlpha = 1;
}

function mount(canvas: HTMLCanvasElement, compact: boolean) {
  const context = canvas.getContext("2d");
  if (!context) return;
  const ctx = context;
  const grid = createGrid();
  function ramp(a: string, b: string) {
    const gradient = ctx.createLinearGradient(0, 0, width, 0);
    gradient.addColorStop(0, a);
    gradient.addColorStop(1, b);
    return gradient;
  }
  let dark = isDarkTheme();
  let palette = (dark ? darkColors : colors).map(([a, b, c, d]) => ({
    base: ramp(a, b),
    ink: ramp(c, d),
  }));
  const pose = { ...rest };
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const target: Pose = { ...rest };
  let raf = 0,
    started = -Infinity,
    last = 0;
  function draw() {
    renderWord(grid, pose);
    ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    if (!compact) drawSparks(ctx, pose, dark);
    ctx.font = 'bold 1.62px Consolas, "Liberation Mono", monospace';
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < width; x++) {
        const n = y * width + x;
        const glyph = grid.glyph[n]!;
        if (!glyph) continue;
        const color = palette[grid.shade[n]!]!;
        ctx.fillStyle = color.base;
        ctx.fillRect(x, (y * height) / rows, 1.04, height / rows + 0.04);
        ctx.fillStyle = color.ink;
        ctx.fillText(String.fromCharCode(glyph), x + 0.5, ((y + 0.5) * height) / rows);
      }
    }
  }
  function resize() {
    if (!canvas.clientWidth) return;
    // Whole-pixel character cells avoid shimmering seams on narrow displays.
    const w =
      width *
      Math.max(
        6,
        Math.ceil((canvas.clientWidth * Math.min(3, window.devicePixelRatio || 1)) / width),
      );
    if (canvas.width === w) return;
    canvas.width = w;
    canvas.height = Math.round((w * height) / width);
    draw();
  }
  function tick(now: number) {
    raf = 0;
    // A coarse ASCII grid doesn't need to rasterize at 120+ fps.
    if (now - last < 16) {
      wake();
      return;
    }
    const dt = Math.min(65, now - last);
    last = now;
    const smoothing = 1 - Math.exp(-dt / 100);
    pose.yaw += (target.yaw - pose.yaw) * smoothing;
    pose.pitch += (target.pitch - pose.pitch) * smoothing;
    const t = (now - started) / 1350;
    pose.wave = t >= 0 && t < 1 ? t : 0;
    const moving = Math.abs(target.yaw - pose.yaw) + Math.abs(target.pitch - pose.pitch) > 0.001;
    if (!moving) {
      pose.yaw = target.yaw;
      pose.pitch = target.pitch;
    }
    draw();
    if (t < 1 || moving) wake();
  }
  function wake() {
    if (!raf && !reducedMotionPreferred()) raf = requestAnimationFrame(tick);
  }
  function move(event: PointerEvent) {
    if (reducedMotionPreferred()) return;
    const rect = canvas.getBoundingClientRect();
    const relative = (n: number) => Math.max(-0.5, Math.min(0.5, n - 0.5));
    target.yaw = relative((event.clientX - rect.left) / rect.width) * 0.82;
    target.pitch = rest.pitch + relative((event.clientY - rect.top) / rect.height) * 0.58;
    wake();
  }
  function reset() {
    Object.assign(target, rest);
    if (reducedMotionPreferred()) {
      cancelAnimationFrame(raf);
      raf = 0;
      started = -Infinity;
      Object.assign(pose, rest);
      draw();
    } else wake();
  }
  function burst(event: MouseEvent) {
    if (reducedMotionPreferred()) return;
    const rect = canvas.getBoundingClientRect();
    pose.origin = event.detail
      ? Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))
      : 0.5;
    started = performance.now();
    wake();
  }
  const themeObserver = new MutationObserver(() => {
    const nextDark = isDarkTheme();
    if (nextDark !== dark) {
      dark = nextDark;
      palette = (dark ? darkColors : colors).map(([a, b, c, d]) => ({
        base: ramp(a, b),
        ink: ramp(c, d),
      }));
      draw();
    }
    if (reducedMotionPreferred()) reset();
  });
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme", "data-reduced-motion"],
  });
  const button = canvas.parentElement!;
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(canvas);
  motion.addEventListener("change", reset);
  button.addEventListener("pointermove", move);
  button.addEventListener("pointerleave", reset);
  button.addEventListener("click", burst);
  if (!compact && !reducedMotionPreferred()) {
    pose.origin = 0;
    started = performance.now();
    wake();
  }
  return () => {
    themeObserver.disconnect();
    resizeObserver.disconnect();
    motion.removeEventListener("change", reset);
    button.removeEventListener("pointermove", move);
    button.removeEventListener("pointerleave", reset);
    button.removeEventListener("click", burst);
    cancelAnimationFrame(raf);
  };
}

export function Mark({ compact = false }: { compact?: boolean }) {
  const { t } = useI18n();
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (ref.current && typeof CanvasRenderingContext2D !== "undefined")
      return mount(ref.current, compact);
  }, [compact]);
  return (
    <button
      type="button"
      className={compact ? styles.compact : styles.hero}
      aria-label={t("播放 SAYACODE 字符动画")}
      title={t("播放 SAYACODE 字符动画")}
    >
      {compact && (
        <span className={styles.signature} aria-hidden="true">
          <svg viewBox="0 0 32 32" width="27" height="27" fill="currentColor">
            <path d="M10 2h20l-5 7H11l-2 3h14l-5 7H1.5L0 16z" />
            <path d="M23 12h7.5l1.5 3-10 15H2l5-7h14l2.5-4H18z" />
          </svg>
          {brand}
        </span>
      )}
      <canvas aria-hidden="true" ref={ref} width={width} height={height}>
        {brand}
      </canvas>
    </button>
  );
}
