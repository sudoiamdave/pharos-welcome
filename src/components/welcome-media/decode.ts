import { clip, welcomeSceneVideo } from "./clip";
import { startEncoders, type SceneFrame } from "./encode";

type Mp4Buffer = ArrayBuffer & { fileStart: number };
type Mp4Track = { id: number; codec: string; nb_samples: number };
type Mp4Sample = {
  cts: number;
  duration: number;
  timescale: number;
  is_sync: boolean;
  data: Uint8Array<ArrayBuffer>;
};
type DataStream = { buffer: ArrayBuffer };
type TrackEntry = { avcC?: { write(stream: DataStream): void } };
type TrackBox = { mdia: { minf: { stbl: { stsd: { entries: TrackEntry[] } } } } };
type Mp4File = {
  onReady(info: { videoTracks: Mp4Track[] }): void;
  onError(message: string): void;
  onSamples(trackId: number, user: unknown, samples: Mp4Sample[]): void;
  appendBuffer(buffer: Mp4Buffer): void;
  flush(): void;
  getTrackById(id: number): TrackBox | undefined;
  setExtractionOptions(id: number, user: unknown, options: { nbSamples: number }): void;
  releaseUsedSamples(id: number, sample: number): void;
  start(): void;
  stop(): void;
};
type Mp4Window = Window & {
  MP4Box?: { createFile(): Mp4File };
  DataStream?: {
    new (buffer: undefined, offset: number, endian: boolean): DataStream;
    BIG_ENDIAN: boolean;
  };
};

const mp4BoxUrl = "https://cdn.jsdelivr.net/npm/mp4box@0.5.2/dist/mp4box.all.min.js";
const mp4BoxIntegrity = "sha384-9oK16t6TCKqCB5OpB/LwRkNa48prlRFQPTYw8tb9uj699JvQ1wjxIq7YO8Z4hn3a";

function loadMp4Box(signal: AbortSignal) {
  const globals = window as Mp4Window;
  return new Promise<void>((resolve, reject) => {
    if (globals.MP4Box && globals.DataStream) {
      resolve();
      return;
    }
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const script = document.createElement("script");
    script.src = mp4BoxUrl;
    script.async = true;
    script.crossOrigin = "anonymous";
    script.integrity = mp4BoxIntegrity;
    const abort = () => finish(signal.reason);
    function finish(error?: unknown) {
      signal.removeEventListener("abort", abort);
      script.onload = null;
      script.onerror = null;
      script.remove();
      if (error) reject(error);
      else resolve();
    }
    script.onload = () => finish(globals.MP4Box && globals.DataStream ? undefined : new Error("MP4 parser did not load"));
    script.onerror = () => finish(new Error("MP4 parser could not be loaded"));
    signal.addEventListener("abort", abort, { once: true });
    document.head.append(script);
  });
}

function runDecoder(stream: ReadableStream<Uint8Array>, onFrame: (frame: SceneFrame) => void, signal: AbortSignal) {
  const { MP4Box, DataStream } = window as Mp4Window;
  if (!MP4Box || !DataStream) throw new Error("MP4 parsing is unavailable");
  const file = MP4Box.createFile();
  const reader = stream.getReader();
  return new Promise<void>((resolve, reject) => {
    const chunks: EncodedVideoChunk[] = [];
    const completed = new Set<number>();
    let decoder: VideoDecoder | undefined;
    let firstTimestamp: number | undefined;
    let extracted = 0;
    let expectedFrames = 0;
    let encoding = 0;
    let readComplete = false;
    let flushing = false;
    let flushed = false;
    let closed = false;
    let workers: Worker[] = [];

    function finish(error?: unknown) {
      if (closed) return;
      closed = true;
      signal.removeEventListener("abort", abort);
      if (decoder && decoder.state !== "closed") decoder.close();
      workers.forEach((worker) => worker.terminate());
      file.stop();
      void reader.cancel().catch(() => undefined);
      if (error) reject(error);
      else resolve();
    }

    const abort = () => finish(signal.reason);
    signal.addEventListener("abort", abort, { once: true });

    function checkComplete() {
      if (!flushed || encoding !== 0) return;
      finish(completed.size === expectedFrames ? undefined : new Error("Some scene frames did not decode"));
    }

    function pump() {
      if (!decoder || closed) return;
      try {
        while (chunks.length && decoder.decodeQueueSize < 4 && encoding < workers.length * 3) {
          decoder.decode(chunks.shift()!);
        }
        if (readComplete && !chunks.length && !flushing) {
          flushing = true;
          void decoder.flush().then(() => {
            flushed = true;
            checkComplete();
          }, finish);
        }
      } catch (error) {
        finish(error);
      }
    }

    function encodeFrame(frame: VideoFrame) {
      const index = Math.round((frame.timestamp - (firstTimestamp ?? 0)) * clip.fps / 1_000_000);
      if (closed || index < 0 || index >= expectedFrames) {
        frame.close();
        return;
      }
      encoding += 1;
      try {
        workers[index % workers.length].postMessage({ index, frame, width: clip.width, height: clip.height }, [frame]);
      } catch (error) {
        frame.close();
        finish(error);
      }
    }

    file.onError = (message) => finish(new Error(message));
    file.onSamples = (trackId, _user, samples) => {
      if (closed) return;
      for (const sample of samples) {
        const timestamp = Math.round(sample.cts * 1_000_000 / sample.timescale);
        firstTimestamp ??= timestamp;
        chunks.push(new EncodedVideoChunk({
          type: sample.is_sync ? "key" : "delta",
          timestamp,
          duration: Math.round(sample.duration * 1_000_000 / sample.timescale),
          data: sample.data,
        }));
      }
      extracted += samples.length;
      file.releaseUsedSamples(trackId, extracted);
      pump();
    };

    file.onReady = ({ videoTracks }) => {
      if (closed || decoder) return;
      const track = videoTracks[0];
      if (!track || !track.codec.startsWith("avc1.") || track.nb_samples !== clip.frameCount) {
        finish(new Error("The scene video track does not match the expected format"));
        return;
      }
      const config = file.getTrackById(track.id)?.mdia.minf.stbl.stsd.entries.find((entry) => entry.avcC)?.avcC;
      if (!config) {
        finish(new Error("The scene video has no decoder configuration"));
        return;
      }
      const description = new DataStream(undefined, 0, DataStream.BIG_ENDIAN);
      config.write(description);
      expectedFrames = track.nb_samples;
      workers = startEncoders((frame) => {
        if (closed) return;
        encoding -= 1;
        completed.add(frame.index);
        onFrame(frame);
        pump();
        checkComplete();
      }, finish);
      decoder = new VideoDecoder({ output: encodeFrame, error: finish });
      decoder.configure({
        codec: track.codec,
        codedWidth: clip.width,
        codedHeight: clip.height,
        description: description.buffer.slice(8),
        hardwareAcceleration: "prefer-software",
      });
      decoder.addEventListener("dequeue", pump);
      file.setExtractionOptions(track.id, null, { nbSamples: 12 });
      file.start();
    };

    async function read() {
      let offset = 0;
      while (!closed) {
        const { done, value } = await reader.read();
        if (closed || done) break;
        const buffer = value.slice().buffer as Mp4Buffer;
        buffer.fileStart = offset;
        offset += value.byteLength;
        file.appendBuffer(buffer);
      }
      if (closed) return;
      file.flush();
      if (!decoder) throw new Error("The scene stream ended without a video track");
      readComplete = true;
      pump();
    }

    if (signal.aborted) abort();
    else void read().catch(finish);
  });
}

export async function decodeWelcomeClip(onFrame: (frame: SceneFrame) => void, signal: AbortSignal) {
  if (typeof VideoDecoder === "undefined" || typeof EncodedVideoChunk === "undefined"
    || typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined"
    || typeof ReadableStream === "undefined") {
    throw new Error("Software video decoding is unavailable");
  }
  const source = new AbortController();
  const abort = () => source.abort(signal.reason);
  signal.throwIfAborted();
  signal.addEventListener("abort", abort, { once: true });
  try {
    const [, response] = await Promise.all([
      loadMp4Box(source.signal),
      fetch(welcomeSceneVideo, { mode: "cors", signal: source.signal }),
    ]);
    if (!response.ok || !response.body) throw new Error("The scene video could not be fetched");
    await runDecoder(response.body, onFrame, source.signal);
  } finally {
    signal.removeEventListener("abort", abort);
    source.abort();
  }
}
