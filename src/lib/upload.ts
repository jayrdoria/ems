import { ApiClientError } from "./api-client";

/** Uploads a file as the raw request body, reporting progress (fetch cannot report upload progress). */
export function uploadFile<T>(
  url: string,
  file: File,
  onProgress: (fraction: number) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.setRequestHeader("content-type", "text/csv");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      const body: unknown = (() => {
        try {
          return JSON.parse(xhr.responseText);
        } catch {
          return null;
        }
      })();
      if (xhr.status >= 200 && xhr.status < 300) return resolve(body as T);
      const err = (body as { error?: { code?: string; message?: string } } | null)?.error;
      reject(
        new ApiClientError(
          xhr.status,
          err?.code ?? "UPLOAD_FAILED",
          err?.message ?? `Upload failed (${xhr.status})`,
        ),
      );
    };
    xhr.onerror = () => reject(new ApiClientError(0, "NETWORK", "Network error during upload"));
    xhr.send(file);
  });
}
