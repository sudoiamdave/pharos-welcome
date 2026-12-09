import { MathUtils, PerspectiveCamera, WebGLRenderer } from "three";
import { createAtlanticRoom, room, stopAngle } from "./atlantic-room";

const walkRadius = 15.6;
const eyeHeight = 1.92;
const glideDuration = 950;
const turn = 2 * Math.PI;

type CameraPose = {
  angle: number;
  yaw: number;
  pitch: number;
  radius: number;
  height: number;
};

export type AtlanticScene = {
  showStop(index: number): void;
  beginDrag(): void;
  drag(offset: number): void;
  dispose(): void;
};

function poseAtStop(index: number): CameraPose {
  const sign = stopAngle(index);
  const angle = sign - 0.125;
  const dx = Math.sin(sign) * room.signRadius - Math.sin(angle) * walkRadius;
  const dz = Math.cos(sign) * room.signRadius - Math.cos(angle) * walkRadius;
  return {
    angle,
    yaw: Math.atan2(dx, dz) - 0.073,
    pitch: Math.atan2(1.81 - eyeHeight, Math.hypot(dx, dz)),
    radius: walkRadius,
    height: eyeHeight,
  };
}

function nearestAngle(from: number, to: number) {
  return from + MathUtils.euclideanModulo(to - from + Math.PI, turn) - Math.PI;
}

export function createAtlanticScene(
  canvas: HTMLCanvasElement,
  context: WebGL2RenderingContext,
  viewport: HTMLDivElement,
  initialStop: number,
  onFailure: () => void,
): AtlanticScene {
  const camera = new PerspectiveCamera(56, 1, 0.06, 40);
  const renderer = new WebGLRenderer({ canvas, context, antialias: true });
  let roomView: ReturnType<typeof createAtlanticRoom> | undefined;
  let observer: ResizeObserver | undefined;
  let pose = poseAtStop(initialStop);
  let dragStart = pose;
  let frame = 0;
  let disposed = false;

  function draw() {
    if (!roomView || disposed) return;
    camera.position.set(Math.sin(pose.angle) * pose.radius, pose.height, -Math.cos(pose.angle) * pose.radius);
    camera.lookAt(camera.position.x + Math.sin(pose.yaw), pose.height + Math.tan(pose.pitch),
      camera.position.z - Math.cos(pose.yaw));
    renderer.render(roomView.scene, camera);
  }

  function safeDraw(render: () => void) {
    try { render(); }
    catch { onFailure(); }
  }

  function resize() {
    const width = viewport.clientWidth;
    const height = viewport.clientHeight;
    if (!width || !height) return;
    camera.aspect = width / height;
    camera.fov = width < height ? 70 : 56;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height, false);
    draw();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(frame);
    observer?.disconnect();
    roomView?.dispose();
    renderer.dispose();
  }

  try {
    roomView = createAtlanticRoom(() => safeDraw(draw));
    resize();
    observer = new ResizeObserver(() => safeDraw(resize));
    observer.observe(viewport);
  } catch (error) {
    dispose();
    throw error;
  }

  function showStop(index: number) {
    cancelAnimationFrame(frame);
    const start = pose;
    const destination = poseAtStop(index);
    const angle = nearestAngle(start.angle, destination.angle);
    const yaw = nearestAngle(start.yaw, destination.yaw);
    const distance = Math.min(1, Math.abs(angle - start.angle) / (Math.PI / 2));
    const started = performance.now();

    function animate(now: number) {
      const progress = MathUtils.clamp((now - started) / glideDuration, 0, 1);
      const travel = 1 - (1 - progress) ** 4;
      const turning = 1 - (1 - progress) ** 2;
      const drift = 1 - (1 - progress) ** 3;
      const arc = Math.sin(drift * Math.PI) * distance;
      pose = {
        angle: MathUtils.lerp(start.angle, angle, travel),
        yaw: MathUtils.lerp(start.yaw, yaw, turning),
        pitch: MathUtils.lerp(start.pitch, destination.pitch, turning),
        radius: MathUtils.lerp(start.radius, destination.radius, drift) - 0.46 * arc,
        height: MathUtils.lerp(start.height, destination.height, drift) + 0.08 * arc,
      };
      safeDraw(draw);
      if (progress < 1 && !disposed) frame = requestAnimationFrame(animate);
    }

    frame = requestAnimationFrame(animate);
  }

  return {
    showStop,
    beginDrag() {
      cancelAnimationFrame(frame);
      dragStart = pose;
    },
    drag(offset) {
      const sweep = MathUtils.clamp(-offset * Math.PI, -Math.PI / 3, Math.PI / 3);
      pose = { ...dragStart, angle: dragStart.angle + sweep, yaw: dragStart.yaw + sweep * 0.8 };
      safeDraw(draw);
    },
    dispose,
  };
}
