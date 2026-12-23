import { computeLayoutCore } from "./autoLayoutCore";

self.onmessage = async (event) => {
  const payload = event.data;
  try {
    const result = await computeLayoutCore({
      ...payload,
      onProgress: (progress) => {
        self.postMessage({ type: "progress", ...progress });
      },
    });
    self.postMessage({ type: "done", ...result });
  } catch (error) {
    self.postMessage({
      type: "error",
      message: error?.message || "Auto-layout failed",
    });
  }
};
