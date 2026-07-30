import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import {
  access,
  mkdtemp,
  mkdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const npmCli = process.env.npm_execpath;

if (!npmCli) {
  throw new Error("Package verification must run through npm.");
}

function runNode(arguments_, options = {}) {
  const result = spawnSync(process.execPath, arguments_, {
    cwd: options.cwd ?? repositoryRoot,
    encoding: null,
    input: options.input,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.error) {
    throw result.error;
  }
  return result;
}

function text(buffer) {
  return buffer?.toString("utf8") ?? "";
}

function expectExit(result, expected, label) {
  assert.equal(
    result.status,
    expected,
    `${label} returned ${String(result.status)}: ${text(result.stderr)}`,
  );
}

const temporaryRoot = await mkdtemp(
  join(tmpdir(), "codex-flight-recorder-package-"),
);

try {
  const packResult = runNode([
    npmCli,
    "pack",
    "--ignore-scripts",
    "--json",
    "--pack-destination",
    temporaryRoot,
  ]);
  expectExit(packResult, 0, "npm pack");
  const packMetadata = JSON.parse(text(packResult.stdout));
  assert.ok(Array.isArray(packMetadata) && packMetadata.length === 1);
  const filename = packMetadata[0]?.filename;
  assert.equal(typeof filename, "string");
  const tarballPath = join(temporaryRoot, filename);

  const consumerRoot = join(temporaryRoot, "consumer");
  await mkdir(consumerRoot);
  await writeFile(
    join(consumerRoot, "package.json"),
    `${JSON.stringify({ name: "clean-consumer", private: true })}\n`,
    "utf8",
  );
  const installResult = runNode(
    [
      npmCli,
      "install",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--offline",
      "--package-lock=false",
      tarballPath,
    ],
    { cwd: consumerRoot },
  );
  expectExit(installResult, 0, "clean local installation");

  const packageRoot = join(
    consumerRoot,
    "node_modules",
    "codex-app-server-flight-recorder",
  );
  const installedPackage = JSON.parse(
    await readFile(join(packageRoot, "package.json"), "utf8"),
  );
  assert.equal(installedPackage.version, "0.1.0");
  assert.equal(installedPackage.dependencies, undefined);

  const binSuffix = process.platform === "win32" ? ".cmd" : "";
  const binPath = join(
    consumerRoot,
    "node_modules",
    ".bin",
    `codex-flight-recorder${binSuffix}`,
  );
  await access(
    binPath,
    process.platform === "win32" ? fsConstants.F_OK : fsConstants.X_OK,
  );
  const cliPath = join(packageRoot, "dist", "cli.js");

  const versionResult = runNode([cliPath, "--version"], { cwd: consumerRoot });
  expectExit(versionResult, 0, "installed version command");
  assert.equal(text(versionResult.stdout), "0.1.0\n");

  const helpResult = runNode([cliPath, "--help"], { cwd: consumerRoot });
  expectExit(helpResult, 0, "installed help command");
  assert.match(text(helpResult.stdout), /record --output/u);
  assert.match(text(helpResult.stdout), /render <trace\.jsonl>/u);

  const outputPrefix = join(consumerRoot, "flight");
  const privacyCanary = "SECRET_PACKAGE_INSTALL_CANARY";
  const rawIdCanary = "raw-package-thread-123";
  const protocolInput = Buffer.from(
    `${JSON.stringify({
      id: 1,
      method: "turn/start",
      params: {
        input: privacyCanary,
        threadId: rawIdCanary,
      },
    })}\n`,
  );
  const recordResult = runNode(
    [
      cliPath,
      "record",
      "--output",
      outputPrefix,
      "--",
      process.execPath,
      "-e",
      "process.stdin.pipe(process.stdout)",
    ],
    { cwd: consumerRoot, input: protocolInput },
  );
  expectExit(recordResult, 0, "installed record command");
  assert.deepEqual(recordResult.stdout, protocolInput);
  assert.equal(text(recordResult.stderr), "");

  const tracePath = `${outputPrefix}.trace.jsonl`;
  const trace = await readFile(tracePath, "utf8");
  assert.doesNotMatch(trace, new RegExp(privacyCanary, "u"));
  assert.doesNotMatch(trace, new RegExp(rawIdCanary, "u"));
  assert.match(trace, /"privacyMode":"value-free"/u);
  assert.match(trace, /"kind":"process"/u);

  const reportPath = join(consumerRoot, "flight.report.html");
  const renderResult = runNode(
    [cliPath, "render", tracePath, "--output", reportPath],
    { cwd: consumerRoot },
  );
  expectExit(renderResult, 0, "installed render command");
  const summary = JSON.parse(
    await readFile(join(consumerRoot, "flight.summary.json"), "utf8"),
  );
  const html = await readFile(reportPath, "utf8");
  assert.equal(summary.complete, true);
  assert.ok(summary.eventCount >= 3);
  assert.doesNotMatch(html, /<script\b/iu);
  assert.doesNotMatch(html, /\b(?:href|src)=/iu);
  assert.doesNotMatch(html, new RegExp(privacyCanary, "u"));

  const overwriteResult = runNode(
    [cliPath, "render", tracePath, "--output", reportPath],
    { cwd: consumerRoot },
  );
  expectExit(overwriteResult, 2, "installed overwrite protection");

  const missingDirectoryResult = runNode(
    [
      cliPath,
      "record",
      "--output",
      join(consumerRoot, "missing-directory", "flight"),
      "--",
      process.execPath,
      "-e",
      "process.exit(0)",
    ],
    { cwd: consumerRoot },
  );
  expectExit(missingDirectoryResult, 2, "installed output-path failure");

  const childCommandCanary =
    "definitely-not-a-command-SECRET_PACKAGE_CHILD_CANARY";
  const spawnFailureResult = runNode(
    [
      cliPath,
      "record",
      "--output",
      join(consumerRoot, "spawn-failure"),
      "--",
      childCommandCanary,
    ],
    { cwd: consumerRoot },
  );
  expectExit(spawnFailureResult, 69, "installed child spawn failure");
  assert.doesNotMatch(
    text(spawnFailureResult.stderr),
    new RegExp(childCommandCanary, "u"),
  );

  const invalidTracePath = join(consumerRoot, "invalid.trace.jsonl");
  await writeFile(invalidTracePath, '{"type":"raw"}\n', "utf8");
  const invalidResult = runNode(
    [
      cliPath,
      "render",
      invalidTracePath,
      "--output",
      join(consumerRoot, "x.html"),
    ],
    { cwd: consumerRoot },
  );
  expectExit(invalidResult, 65, "installed strict trace validation");

  process.stdout.write(
    `${JSON.stringify({
      binLinked: true,
      cleanInstall: true,
      eventCount: summary.eventCount,
      packageFiles: packMetadata[0]?.entryCount,
      privacyCanariesAbsent: true,
      reportScriptFree: true,
      safeSpawnExitCode: 69,
      strictExitCode: 65,
      version: installedPackage.version,
    })}\n`,
  );
} finally {
  await rm(temporaryRoot, { force: true, recursive: true });
}
