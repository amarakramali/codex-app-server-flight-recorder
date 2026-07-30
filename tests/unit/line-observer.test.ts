import { PassThrough } from "node:stream";

import { describe, expect, it } from "vitest";

import {
  LineObserver,
  ObservingTransform,
  type LineObservation,
  type OversizeObservation,
} from "../../src/record/line-observer.js";

describe("LineObserver", () => {
  it("frames split LF and CRLF messages without including delimiters", () => {
    const lines: LineObservation[] = [];
    const oversize: OversizeObservation[] = [];
    const observer = new LineObserver({
      maxLineBytes: 100,
      onLine: (line) => lines.push(line),
      onOversize: (line) => oversize.push(line),
    });

    observer.push(Buffer.from('{"a":'));
    observer.push(Buffer.from("1}\r\n{}\n"));

    expect(
      lines.map(({ line, payloadBytes }) => ({
        line: line.toString("utf8"),
        payloadBytes,
      })),
    ).toEqual([
      { line: '{"a":1}', payloadBytes: 8 },
      { line: "{}", payloadBytes: 2 },
    ]);
    expect(oversize).toEqual([]);
  });

  it("bounds memory and resumes observation after an oversized line", () => {
    const lines: string[] = [];
    const oversize: OversizeObservation[] = [];
    const observer = new LineObserver({
      maxLineBytes: 4,
      onLine: ({ line }) => lines.push(line.toString("utf8")),
      onOversize: (line) => oversize.push(line),
    });

    observer.push(Buffer.from("123"));
    observer.push(Buffer.from("45\n{}\n"));

    expect(oversize).toEqual([{ payloadBytes: 5 }]);
    expect(lines).toEqual(["{}"]);
  });

  it("observes a trailing partial line on stream end", () => {
    const lines: string[] = [];
    const observer = new LineObserver({
      maxLineBytes: 100,
      onLine: ({ line }) => lines.push(line.toString("utf8")),
      onOversize: () => undefined,
    });

    observer.push(Buffer.from('{"partial":true}'));
    observer.end();

    expect(lines).toEqual(['{"partial":true}']);
  });

  it("forwards the original bytes unchanged", async () => {
    const input = Buffer.from('{"method":"initialize"}\r\n');
    const chunks: Buffer[] = [];
    const transform = new ObservingTransform(
      new LineObserver({
        maxLineBytes: 100,
        onLine: () => undefined,
        onOversize: () => undefined,
      }),
    );
    const output = new PassThrough();
    output.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));

    transform.pipe(output);
    transform.end(input);
    await new Promise<void>((resolve) => output.once("end", resolve));

    expect(Buffer.concat(chunks)).toEqual(input);
  });
});
