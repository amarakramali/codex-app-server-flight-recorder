import { open, type FileHandle } from "node:fs/promises";

import type { TraceHeader, TraceRecord } from "../protocol/trace-types.js";

export interface TraceWriterOptions {
  readonly onFailure: () => void;
  readonly path: string;
  readonly toolVersion: string;
}

export class TraceWriter {
  readonly #handle: FileHandle;
  readonly #onFailure: () => void;
  #disabled = false;
  #failureReported = false;
  #pending: Promise<void> = Promise.resolve();

  private constructor(handle: FileHandle, onFailure: () => void) {
    this.#handle = handle;
    this.#onFailure = onFailure;
  }

  static async create(options: TraceWriterOptions): Promise<TraceWriter> {
    const handle = await open(options.path, "wx", 0o600);
    const writer = new TraceWriter(handle, options.onFailure);
    const header: TraceHeader = {
      formatVersion: 1,
      privacyMode: "value-free",
      toolVersion: options.toolVersion,
      transport: "stdio",
      type: "header",
    };

    try {
      await handle.writeFile(`${JSON.stringify(header)}\n`, "utf8");
    } catch (error) {
      await handle.close().catch(() => undefined);
      throw error;
    }

    return writer;
  }

  append(record: TraceRecord): void {
    if (this.#disabled) {
      return;
    }

    const serialized = `${JSON.stringify(record)}\n`;
    this.#pending = this.#pending.then(async () => {
      if (this.#disabled) {
        return;
      }
      try {
        await this.#handle.writeFile(serialized, "utf8");
      } catch {
        this.#disabled = true;
        if (!this.#failureReported) {
          this.#failureReported = true;
          this.#onFailure();
        }
      }
    });
  }

  async close(): Promise<void> {
    await this.#pending;
    await this.#handle.close();
  }
}
