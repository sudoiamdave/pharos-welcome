const assetRoot = "https://d8j0ntlcm91z4.cloudfront.net/user_38xzZboKViGWJOttwIXH07lWA1P";

export const welcomeSceneVideo = `${assetRoot}/hf_20261107_145142_a39216fc-13cf-4ce3-baf8-d9bdbfd5f955.mp4`;
export const staticSceneQuery = "(max-width: 820px), (prefers-reduced-motion: reduce)";
export const clip = { width: 1280, height: 720, fps: 24, frameCount: 241 } as const;

const stills = {
  hero: "hf_20261107_005547_8a9e6889-76aa-4688-81b5-4452d9afa4ad.png",
  story: "hf_20261107_005547_a3e2027b-0bcb-455d-bef4-6c0c6d722cb1.png",
};

export type StillVariant = keyof typeof stills;

export function stillSource(variant: StillVariant, width: number) {
  const original = encodeURIComponent(`${assetRoot}/${stills[variant]}`);
  return `https://images.higgs.ai/?default=1&output=webp&url=${original}&w=${width}&q=85`;
}

export function stillWidth(viewportWidth: number, pixelRatio: number) {
  return Math.min(2048, Math.max(1024, Math.round(viewportWidth * pixelRatio * 1.05 / 64) * 64));
}

export function frameTarget(stageTop: number, stageHeight: number, viewportHeight: number) {
  const travel = Math.max(1, stageHeight - viewportHeight);
  return Math.max(0, Math.min(1, -stageTop / (travel * 0.85))) * (clip.frameCount - 1);
}

export function frameRect(width: number, height: number, frame: number) {
  const ratio = clip.width / clip.height;
  const startWidth = Math.max(width, Math.max(width * 900 / 1440, height) * ratio);
  const t = Math.min(1, Math.max(0, (frame / (clip.frameCount - 1) - 0.35) / 0.55));
  const blend = t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
  const displayWidth = startWidth + (height * ratio - startWidth) * blend;
  return { x: (width - displayWidth) / 2, width: displayWidth, height: displayWidth / ratio, blend };
}
