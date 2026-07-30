import { randomUUID } from "node:crypto";
import { link, open, unlink } from "node:fs/promises";
import { extname } from "node:path";

import { renderHtml } from "./html.js";
import { readTrace, TraceFormatError } from "./trace-reader.js";
import { buildSummary } from "./summary.js";

export interface RenderReportOptions {
  readonly outputPath: string;
  readonly tracePath: string;
}

export interface RenderReportResult {
  readonly reportPath: string;
  readonly summaryPath: string;
}

export class RenderReportError extends Error {
  readonly exitCode: 2;
  readonly safeMessage: string;

  constructor(safeMessage: string) {
    super(safeMessage);
    this.name = "RenderReportError";
    this.exitCode = 2;
    this.safeMessage = safeMessage;
  }
}

function summaryPathFor(outputPath: string): string {
  if (outputPath.endsWith(".report.html")) {
    return `${outputPath.slice(0, -".report.html".length)}.summary.json`;
  }
  const extension = extname(outputPath);
  const stem =
    extension.length === 0
      ? outputPath
      : outputPath.slice(0, -extension.length);
  return `${stem}.summary.json`;
}

async function writeTemporary(path: string, content: string): Promise<void> {
  const handle = await open(path, "wx", 0o600);
  try {
    await handle.writeFile(content, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function removeIfPresent(path: string): Promise<void> {
  await unlink(path).catch(() => undefined);
}

export async function renderReport(
  options: RenderReportOptions,
): Promise<RenderReportResult> {
  const trace = await readTrace(options.tracePath);
  const summary = buildSummary(trace);
  const html = renderHtml(trace, summary);
  const summaryPath = summaryPathFor(options.outputPath);
  if (summaryPath === options.outputPath) {
    throw new RenderReportError("The report and summary paths must differ.");
  }

  const suffix = `.tmp-${process.pid}-${randomUUID()}`;
  const temporaryReport = `${options.outputPath}${suffix}`;
  const temporarySummary = `${summaryPath}${suffix}`;
  let summaryPublished = false;
  let reportPublished = false;

  try {
    await writeTemporary(
      temporarySummary,
      `${JSON.stringify(summary, null, 2)}\n`,
    );
    await writeTemporary(temporaryReport, html);
    await link(temporarySummary, summaryPath);
    summaryPublished = true;
    await link(temporaryReport, options.outputPath);
    reportPublished = true;
  } catch (error) {
    if (summaryPublished && !reportPublished) {
      await removeIfPresent(summaryPath);
    }
    if (
      isObjectWithCode(error) &&
      (error.code === "EEXIST" || error.code === "EPERM")
    ) {
      throw new RenderReportError(
        "Cannot create report artifacts because an output already exists or is not writable.",
      );
    }
    if (
      error instanceof TraceFormatError ||
      error instanceof RenderReportError
    ) {
      throw error;
    }
    throw new Error("Report artifact generation failed.");
  } finally {
    await Promise.all([
      removeIfPresent(temporaryReport),
      removeIfPresent(temporarySummary),
    ]);
  }

  return { reportPath: options.outputPath, summaryPath };
}

function isObjectWithCode(value: unknown): value is { code: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "code" in value &&
    typeof value.code === "string"
  );
}
