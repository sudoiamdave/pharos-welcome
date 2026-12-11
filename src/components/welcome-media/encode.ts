export type SceneFrame = {
  index: number;
  blob: Blob;
  left: string;
  right: string;
};

export function edgeColor(data: Uint8ClampedArray) {
  let red = 0;
  let green = 0;
  let blue = 0;
  for (let offset = 0; offset < data.length; offset += 4) {
    red += data[offset];
    green += data[offset + 1];
    blue += data[offset + 2];
  }
  const pixels = data.length / 4;
  return `rgb(${Math.round(red / pixels)} ${Math.round(green / pixels)} ${Math.round(blue / pixels)})`;
}

const workerCode = `
const edgeColor = ${edgeColor.toString()};
let canvas, context;
let sequence = Promise.resolve();
self.onmessage = ({data}) => {
  sequence = sequence.then(async () => {
    const {index, frame, width, height} = data;
    try {
      if (!canvas) {
        canvas = new OffscreenCanvas(width, height);
        context = canvas.getContext('2d', {willReadFrequently: true});
      }
      context.drawImage(frame, 0, 0, width, height);
    } finally {
      frame.close();
    }
    const left = edgeColor(context.getImageData(0, 0, 4, height).data);
    const right = edgeColor(context.getImageData(width - 4, 0, 4, height).data);
    const blob = await canvas.convertToBlob({type: 'image/jpeg', quality: 0.88});
    self.postMessage({index, blob, left, right});
  }).catch(() => self.postMessage({error: true}));
};`;

export function startEncoders(onFrame: (frame: SceneFrame) => void, onError: (error: Error) => void) {
  const workers: Worker[] = [];
  const limit = Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 2) - 1));
  const source = URL.createObjectURL(new Blob([workerCode], { type: "text/javascript" }));
  try {
    for (let index = 0; index < limit; index++) {
      const worker = new Worker(source);
      worker.onmessage = ({ data }: MessageEvent<SceneFrame | { error: true }>) => {
        if ("error" in data) onError(new Error("The scene frame encoder failed"));
        else onFrame(data);
      };
      worker.onerror = () => onError(new Error("The scene frame worker failed"));
      workers.push(worker);
    }
    return workers;
  } catch (error) {
    workers.forEach((worker) => worker.terminate());
    throw error;
  } finally {
    URL.revokeObjectURL(source);
  }
}
