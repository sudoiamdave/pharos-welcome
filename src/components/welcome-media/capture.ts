import { clip, welcomeSceneVideo } from "./clip";
import { edgeColor, type SceneFrame } from "./encode";

export function captureWelcomeClip(onFrame: (frame: SceneFrame) => void, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const video = document.createElement("video");
    const canvas = document.createElement("canvas");
    canvas.width = clip.width;
    canvas.height = clip.height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) {
      reject(new Error("The scene canvas is unavailable"));
      return;
    }
    const captured = new Set<number>();
    let videoFrame = 0;
    let animationFrame = 0;
    let pending = 0;
    let ended = false;
    let closed = false;

    function finish(error?: unknown) {
      if (closed) return;
      closed = true;
      signal.removeEventListener("abort", abort);
      video.removeEventListener("ended", end);
      video.removeEventListener("error", unableToPlay);
      video.removeEventListener("loadeddata", firstFrame);
      if (videoFrame) video.cancelVideoFrameCallback(videoFrame);
      if (animationFrame) cancelAnimationFrame(animationFrame);
      video.pause();
      video.removeAttribute("src");
      video.load();
      video.remove();
      if (error) reject(error);
      else resolve();
    }

    const abort = () => finish(signal.reason);
    const unableToPlay = () => finish(new Error("The scene video could not play"));
    function checkEnd() {
      if (!ended || pending) return;
      finish(captured.size > 1 ? undefined : new Error("The scene video did not produce frames"));
    }

    function capture(time: number) {
      if (closed || !context || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
      const index = Math.min(clip.frameCount - 1, Math.round(time * clip.fps));
      if (captured.has(index) || pending >= 5) return;
      try {
        context.drawImage(video, 0, 0, clip.width, clip.height);
        const left = edgeColor(context.getImageData(0, 0, 4, clip.height).data);
        const right = edgeColor(context.getImageData(clip.width - 4, 0, 4, clip.height).data);
        captured.add(index);
        pending += 1;
        canvas.toBlob((blob) => {
          if (closed) return;
          pending -= 1;
          if (blob) onFrame({ index, blob, left, right });
          else captured.delete(index);
          checkEnd();
        }, "image/jpeg", 0.88);
      } catch (error) {
        finish(error);
      }
    }

    function captureVideoFrame(_now: number, frame: VideoFrameCallbackMetadata) {
      capture(frame.mediaTime);
      if (!closed && !ended) videoFrame = video.requestVideoFrameCallback(captureVideoFrame);
    }

    function captureAnimationFrame() {
      capture(video.currentTime);
      if (!closed && !ended) animationFrame = requestAnimationFrame(captureAnimationFrame);
    }

    const firstFrame = () => capture(0);
    function end() {
      capture((clip.frameCount - 1) / clip.fps);
      ended = true;
      checkEnd();
    }

    if (signal.aborted) {
      abort();
      return;
    }
    signal.addEventListener("abort", abort, { once: true });
    video.addEventListener("ended", end, { once: true });
    video.addEventListener("error", unableToPlay, { once: true });
    video.addEventListener("loadeddata", firstFrame, { once: true });
    video.crossOrigin = "anonymous";
    video.muted = true;
    video.playsInline = true;
    video.playbackRate = 0.5;
    video.defaultPlaybackRate = 0.5;
    video.tabIndex = -1;
    video.setAttribute("aria-hidden", "true");
    video.style.cssText = "position:fixed;top:0;left:0;width:2px;height:2px;opacity:.01;pointer-events:none";
    document.body.append(video);
    video.src = welcomeSceneVideo;
    if (typeof video.requestVideoFrameCallback === "function") videoFrame = video.requestVideoFrameCallback(captureVideoFrame);
    else animationFrame = requestAnimationFrame(captureAnimationFrame);
    void video.play().catch(finish);
  });
}
