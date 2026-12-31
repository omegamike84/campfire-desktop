interface EncodeRequest {
  seq: number;
  identity: string;
  bitmap: ImageBitmap;
  width: number;
  height: number;
  quality?: number;
}

interface EncodeResponse {
  seq: number;
  identity: string;
  blob: Blob | null;
}

interface WorkerScopeLike {
  onmessage: ((ev: MessageEvent<EncodeRequest>) => void) | null;
  postMessage: (msg: EncodeResponse) => void;
}

const workerScope = self as unknown as WorkerScopeLike;

let canvas: OffscreenCanvas | null = null;
let ctx: OffscreenCanvasRenderingContext2D | null = null;

workerScope.onmessage = (ev: MessageEvent<EncodeRequest>) => {
  const { seq, identity, bitmap, width, height, quality = 0.72 } = ev.data;
  void (async () => {
    try {
      if (!canvas || canvas.width !== width || canvas.height !== height) {
        canvas = new OffscreenCanvas(width, height);
        ctx = canvas.getContext("2d");
      }
      if (!ctx) {
        workerScope.postMessage({ seq, identity, blob: null });
        return;
      }
      ctx.drawImage(bitmap, 0, 0, width, height);
      const blob = await canvas.convertToBlob({ type: "image/jpeg", quality });
      workerScope.postMessage({ seq, identity, blob });
    } catch {
      workerScope.postMessage({ seq, identity, blob: null });
    } finally {
      try {
        bitmap.close();
      } catch {
        // ignore already closed bitmap
      }
    }
  })();
};
