import { EventEmitter } from "node:events";

import { describe, expect, it, vi } from "vitest";

import {
  childExitCode,
  type ForwardedSignal,
  type SignalSource,
  TransportLifecycle,
} from "../../src/record/transport-lifecycle.js";

class FakeSignalSource extends EventEmitter implements SignalSource {
  override off(signal: ForwardedSignal, listener: () => void): this {
    return super.off(signal, listener);
  }

  override on(signal: ForwardedSignal, listener: () => void): this {
    return super.on(signal, listener);
  }
}

describe("TransportLifecycle", () => {
  it("forwards only the first termination request and removes listeners", () => {
    const child = new EventEmitter();
    const output = new EventEmitter();
    const signals = new FakeSignalSource();
    const kill = vi.fn(() => true);
    const lifecycle = new TransportLifecycle({
      childEvents: child,
      killChild: kill,
      outputEvents: output,
      signalSource: signals,
    });

    signals.emit("SIGINT");
    signals.emit("SIGINT");
    signals.emit("SIGTERM");
    output.emit("close");

    expect(kill).toHaveBeenCalledTimes(1);
    expect(kill).toHaveBeenCalledWith("SIGINT");
    child.emit("close");
    expect(signals.listenerCount("SIGINT")).toBe(0);
    expect(signals.listenerCount("SIGTERM")).toBe(0);
    expect(output.listenerCount("close")).toBe(0);
    expect(output.listenerCount("error")).toBe(0);
    lifecycle.dispose();
  });

  it.each(["close", "error"] as const)(
    "terminates the child when parent output emits %s",
    (event) => {
      const child = new EventEmitter();
      const output = new EventEmitter();
      const signals = new FakeSignalSource();
      const kill = vi.fn(() => true);
      const onOutputDisconnect = vi.fn();
      const lifecycle = new TransportLifecycle({
        childEvents: child,
        killChild: kill,
        onOutputDisconnect,
        outputEvents: output,
        signalSource: signals,
      });

      output.emit(event);

      expect(kill).toHaveBeenCalledOnce();
      expect(kill).toHaveBeenCalledWith("SIGTERM");
      expect(onOutputDisconnect).toHaveBeenCalledOnce();
      lifecycle.dispose();
    },
  );

  it("tolerates an unsupported signal source and a child exit race", () => {
    const child = new EventEmitter();
    const output = new EventEmitter();
    const signalSource: SignalSource = {
      off: () => undefined,
      on: () => {
        throw new Error("unsupported");
      },
    };
    const lifecycle = new TransportLifecycle({
      childEvents: child,
      killChild: () => {
        throw new Error("already exited");
      },
      outputEvents: output,
      signalSource,
    });

    expect(() => output.emit("close")).not.toThrow();
    expect(() => child.emit("close")).not.toThrow();
    lifecycle.dispose();
  });
});

describe("childExitCode", () => {
  it.each([
    [0, null, 0],
    [17, null, 17],
    [null, "SIGINT", 130],
    [null, "SIGTERM", 143],
    [null, "SIGHUP", 128],
    [null, null, 128],
  ] as const)("maps code %s and signal %s to %s", (code, signal, expected) => {
    expect(childExitCode(code, signal)).toBe(expected);
  });
});
