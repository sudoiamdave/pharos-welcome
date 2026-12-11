import { captureWelcomeClip } from "./capture";
import { clip, frameRect, frameTarget } from "./clip";
import { decodeWelcomeClip } from "./decode";
import type { SceneFrame } from "./encode";

const bitmapLimit = 56;
const bitmapQueueLimit = 8;
const lastIndex = clip.frameCount - 1;

type FrameLoader = (onFrame: (frame: SceneFrame) => void, signal: AbortSignal) => Promise<void>;
type PaintedFrame = SceneFrame & { bitmap: ImageBitmap };

function drawImage(context: CanvasRenderingContext2D, frame: PaintedFrame, rect: ReturnType<typeof frameRect>) {
  const canvas = context.canvas;
  const rightEdge = rect.x + rect.width;
  if (rect.x > 0) {
    context.fillStyle = frame.left;
    context.fillRect(0, 0, rect.x, canvas.height);
    context.fillStyle = frame.right;
    context.fillRect(rightEdge, 0, canvas.width - rightEdge, canvas.height);
  }
  context.drawImage(frame.bitmap, rect.x, 0, rect.width, rect.height);
  if (rect.x <= 0) return;
  const feather = rect.width * 0.06;
  const left = context.createLinearGradient(rect.x, 0, rect.x + feather, 0);
  const right = context.createLinearGradient(rightEdge - feather, 0, rightEdge, 0);
  left.addColorStop(0, frame.left);
  left.addColorStop(1, "transparent");
  right.addColorStop(0, "transparent");
  right.addColorStop(1, frame.right);
  context.fillStyle = left;
  context.fillRect(rect.x, 0, feather, canvas.height);
  context.fillStyle = right;
  context.fillRect(rightEdge - feather, 0, feather, canvas.height);
}

function startSource(load: FrameLoader, accept: (frame: SceneFrame) => void, signal: AbortSignal) {
  const attempt = new AbortController();
  const abort = () => attempt.abort(signal.reason);
  let timeout = 0;
  function restartTimer() {
    window.clearTimeout(timeout);
    timeout = window.setTimeout(() => {
      if (document.hidden) restartTimer();
      else attempt.abort(new Error("The scene stopped loading"));
    }, 15_000);
  }
  signal.throwIfAborted();
  signal.addEventListener("abort", abort, { once: true });
  restartTimer();
  return load((frame) => {
    restartTimer();
    accept(frame);
  }, attempt.signal).finally(() => {
    window.clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
  });
}

export function startWelcomeScene({ stage, canvas, onReady, onFailure }: {
  stage: HTMLDivElement;
  canvas: HTMLCanvasElement;
  onReady(): void;
  onFailure(): void;
}) {
  const context = canvas.getContext("2d", { alpha: false });
  const host = canvas.parentElement;
  if (!context || !host || typeof createImageBitmap !== "function") {
    onFailure();
    return () => undefined;
  }

  const controller = new AbortController();
  const compressed = new Map<number, SceneFrame>();
  const bitmaps = new Map<number, PaintedFrame>();
  const queued = new Set<number>();
  const unavailable = new Set<number>();
  let target = 0;
  let playhead = 0;
  let tickId = 0;
  let lastTick = 0;
  let previousDraw = "";
  let firstPaint = false;
  let reveal = 0;

  function schedule() {
    if (!tickId && !controller.signal.aborted) tickId = requestAnimationFrame(tick);
  }

  function updateTarget() {
    const bounds = stage.getBoundingClientRect();
    target = frameTarget(bounds.top, bounds.height, host!.clientHeight);
    schedule();
  }

  function resize() {
    const pixelRatio = Math.min(devicePixelRatio || 1, 1.5);
    const width = Math.max(1, Math.round(canvas.clientWidth * pixelRatio));
    const height = Math.max(1, Math.round(canvas.clientHeight * pixelRatio));
    if (width !== canvas.width || height !== canvas.height) {
      canvas.width = width;
      canvas.height = height;
      previousDraw = "";
    }
    updateTarget();
  }

  function accept(frame: SceneFrame) {
    compressed.set(frame.index, frame);
    host!.dataset.sceneFrames = String(compressed.size);
    schedule();
  }

  function decodeBitmap(index: number) {
    if (queued.size >= bitmapQueueLimit || queued.has(index) || bitmaps.has(index) || unavailable.has(index)) return;
    const frame = compressed.get(index);
    if (!frame) return;
    queued.add(index);
    void createImageBitmap(frame.blob).then((bitmap) => {
      if (controller.signal.aborted) {
        bitmap.close();
        return;
      }
      bitmaps.set(index, { ...frame, bitmap });
      if (bitmaps.size > bitmapLimit) {
        const oldest = bitmaps.keys().next().value!;
        bitmaps.get(oldest)?.bitmap.close();
        bitmaps.delete(oldest);
      }
    }).catch(() => {
      unavailable.add(index);
      if (index === 0 && !firstPaint && !controller.signal.aborted) onFailure();
    }).finally(() => {
      queued.delete(index);
      schedule();
    });
  }

  function prefetch() {
    const origin = Math.floor(playhead);
    const destination = Math.floor(target);
    if (!firstPaint) decodeBitmap(0);
    for (const index of [origin, origin + 1, destination, destination + 1]) decodeBitmap(index);
    const low = Math.max(0, Math.min(origin, destination) - 4);
    const high = Math.min(lastIndex, Math.max(origin, destination) + 14);
    for (let index = low; index <= high && queued.size < bitmapQueueLimit; index++) decodeBitmap(index);
  }

  function nearestBitmap(index: number) {
    for (let distance = 0; distance <= 12; distance++) {
      const frame = bitmaps.get(index - distance) ?? bitmaps.get(index + distance);
      if (!frame) continue;
      bitmaps.delete(frame.index);
      bitmaps.set(frame.index, frame);
      return frame;
    }
    return firstPaint ? undefined : bitmaps.get(0);
  }

  function paint() {
    const index = Math.floor(playhead);
    const first = nearestBitmap(index);
    if (!first) return;
    const second = first.index === index ? bitmaps.get(index + 1) : undefined;
    const mix = second ? Math.round((playhead - index) * 100) / 100 : 0;
    const rect = frameRect(canvas.width, canvas.height, playhead);
    const drawKey = `${first.index}:${second?.index}:${mix}:${rect.blend.toFixed(3)}`;
    if (drawKey === previousDraw) return;
    previousDraw = drawKey;
    context!.globalAlpha = 1;
    drawImage(context!, first, rect);
    if (second && mix > 0) {
      context!.globalAlpha = mix;
      drawImage(context!, second, rect);
      context!.globalAlpha = 1;
      bitmaps.delete(second.index);
      bitmaps.set(second.index, second);
    }
    host!.dataset.sceneFrame = String(first.index + mix);
    if (firstPaint) return;
    firstPaint = true;
    reveal = requestAnimationFrame(() => {
      reveal = requestAnimationFrame(onReady);
    });
  }

  function tick(now: number) {
    tickId = 0;
    const elapsed = Math.min(83.5, lastTick ? now - lastTick : 16.7);
    const follow = document.documentElement.classList.contains("lenis-smooth") ? 0.6 : 0.25;
    lastTick = now;
    playhead += (target - playhead) * (1 - (1 - follow) ** (elapsed / 16.7));
    if (Math.abs(target - playhead) < 0.02) playhead = target;
    prefetch();
    paint();
    if (playhead !== target) schedule();
  }

  async function load() {
    try {
      await startSource(decodeWelcomeClip, accept, controller.signal);
    } catch {
      if (controller.signal.aborted) return;
      await startSource(captureWelcomeClip, accept, controller.signal);
    }
  }

  function stop() {
    controller.abort();
    cancelAnimationFrame(tickId);
    cancelAnimationFrame(reveal);
    window.removeEventListener("scroll", updateTarget);
    window.removeEventListener("resize", resize);
    canvas.removeEventListener("contextlost", onFailure);
    observer.disconnect();
    bitmaps.forEach(({ bitmap }) => bitmap.close());
    bitmaps.clear();
    compressed.clear();
  }

  const observer = new ResizeObserver(resize);
  observer.observe(stage);
  observer.observe(host);
  window.addEventListener("scroll", updateTarget, { passive: true });
  window.addEventListener("resize", resize, { passive: true });
  canvas.addEventListener("contextlost", onFailure);
  resize();
  playhead = target;
  void load().catch(() => {
    if (!controller.signal.aborted) onFailure();
  });
  return stop;
}
