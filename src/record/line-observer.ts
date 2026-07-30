import { Transform, type TransformCallback } from "node:stream";

export interface LineObservation {
  readonly line: Buffer;
  readonly payloadBytes: number;
}

export interface OversizeObservation {
  readonly payloadBytes: number;
}

export interface LineObserverOptions {
  readonly maxLineBytes: number;
  readonly onLine: (observation: LineObservation) => void;
  readonly onOversize: (observation: OversizeObservation) => void;
}

export class LineObserver {
  readonly #maxLineBytes: number;
  readonly #onLine: (observation: LineObservation) => void;
  readonly #onOversize: (observation: OversizeObservation) => void;
  #bufferedBytes = 0;
  #parts: Buffer[] = [];
  #skippedBytes = 0;

  constructor(options: LineObserverOptions) {
    if (
      !Number.isSafeInteger(options.maxLineBytes) ||
      options.maxLineBytes < 1
    ) {
      throw new RangeError("maxLineBytes must be a positive safe integer");
    }
    this.#maxLineBytes = options.maxLineBytes;
    this.#onLine = options.onLine;
    this.#onOversize = options.onOversize;
  }

  push(chunk: Buffer): void {
    let offset = 0;
    while (offset < chunk.length) {
      const newline = chunk.indexOf(0x0a, offset);
      const end = newline === -1 ? chunk.length : newline;
      const segment = chunk.subarray(offset, end);
      this.#appendSegment(segment);

      if (newline === -1) {
        return;
      }

      this.#finishLine();
      offset = newline + 1;
    }
  }

  end(): void {
    if (this.#bufferedBytes > 0 || this.#skippedBytes > 0) {
      this.#finishLine();
    }
  }

  #appendSegment(segment: Buffer): void {
    if (this.#skippedBytes > 0) {
      this.#skippedBytes += segment.length;
      return;
    }

    const nextSize = this.#bufferedBytes + segment.length;
    if (nextSize > this.#maxLineBytes) {
      this.#parts = [];
      this.#bufferedBytes = 0;
      this.#skippedBytes = nextSize;
      return;
    }

    if (segment.length > 0) {
      this.#parts.push(Buffer.from(segment));
      this.#bufferedBytes = nextSize;
    }
  }

  #finishLine(): void {
    if (this.#skippedBytes > 0) {
      this.#onOversize({ payloadBytes: this.#skippedBytes });
      this.#skippedBytes = 0;
      this.#parts = [];
      this.#bufferedBytes = 0;
      return;
    }

    const combined =
      this.#parts.length === 1
        ? (this.#parts[0] ?? Buffer.alloc(0))
        : Buffer.concat(this.#parts, this.#bufferedBytes);
    const line = combined.at(-1) === 0x0d ? combined.subarray(0, -1) : combined;
    this.#onLine({ line, payloadBytes: combined.length });
    this.#parts = [];
    this.#bufferedBytes = 0;
  }
}

export class ObservingTransform extends Transform {
  readonly #observer: LineObserver;

  constructor(observer: LineObserver) {
    super();
    this.#observer = observer;
  }

  override _transform(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: TransformCallback,
  ): void {
    this.#observer.push(chunk);
    callback(null, chunk);
  }

  override _flush(callback: TransformCallback): void {
    this.#observer.end();
    callback();
  }
}
