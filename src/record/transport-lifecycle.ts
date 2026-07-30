import type { EventEmitter } from "node:events";

export type ForwardedSignal = "SIGINT" | "SIGTERM";

export interface SignalSource {
  on(signal: ForwardedSignal, listener: () => void): void;
  off(signal: ForwardedSignal, listener: () => void): void;
}

export interface TransportLifecycleOptions {
  readonly childEvents: EventEmitter;
  readonly killChild: (signal: ForwardedSignal) => boolean;
  readonly onOutputDisconnect?: () => void;
  readonly outputEvents: EventEmitter;
  readonly signalSource: SignalSource;
}

export const PROCESS_SIGNAL_SOURCE: SignalSource = {
  off: (signal, listener) => {
    process.off(signal, listener);
  },
  on: (signal, listener) => {
    process.on(signal, listener);
  },
};

export function childExitCode(
  code: number | null,
  signal: NodeJS.Signals | null,
): number {
  if (code !== null) {
    return code;
  }
  if (signal === "SIGINT") {
    return 130;
  }
  if (signal === "SIGTERM") {
    return 143;
  }
  return 128;
}

export class TransportLifecycle {
  readonly #attachedSignals = new Set<ForwardedSignal>();
  readonly #childEvents: EventEmitter;
  readonly #killChild: (signal: ForwardedSignal) => boolean;
  readonly #onOutputDisconnectCallback: (() => void) | undefined;
  readonly #outputEvents: EventEmitter;
  readonly #signalSource: SignalSource;
  #stopped = false;
  #terminationRequested = false;

  readonly #onChildClose = (): void => {
    this.dispose();
  };

  readonly #onOutputDisconnect = (): void => {
    try {
      this.#onOutputDisconnectCallback?.();
    } catch {
      // Disconnect cleanup is best-effort; termination must still proceed.
    }
    this.#requestTermination("SIGTERM");
  };

  readonly #onSigint = (): void => {
    this.#requestTermination("SIGINT");
  };

  readonly #onSigterm = (): void => {
    this.#requestTermination("SIGTERM");
  };

  constructor(options: TransportLifecycleOptions) {
    this.#childEvents = options.childEvents;
    this.#killChild = options.killChild;
    this.#onOutputDisconnectCallback = options.onOutputDisconnect;
    this.#outputEvents = options.outputEvents;
    this.#signalSource = options.signalSource;

    this.#childEvents.once("close", this.#onChildClose);
    this.#outputEvents.once("close", this.#onOutputDisconnect);
    this.#outputEvents.on("error", this.#onOutputDisconnect);
    this.#attachSignal("SIGINT", this.#onSigint);
    this.#attachSignal("SIGTERM", this.#onSigterm);
  }

  dispose(): void {
    if (this.#stopped) {
      return;
    }
    this.#stopped = true;
    this.#childEvents.off("close", this.#onChildClose);
    this.#outputEvents.off("close", this.#onOutputDisconnect);
    this.#outputEvents.off("error", this.#onOutputDisconnect);
    if (this.#attachedSignals.has("SIGINT")) {
      this.#signalSource.off("SIGINT", this.#onSigint);
    }
    if (this.#attachedSignals.has("SIGTERM")) {
      this.#signalSource.off("SIGTERM", this.#onSigterm);
    }
    this.#attachedSignals.clear();
  }

  #attachSignal(signal: ForwardedSignal, listener: () => void): void {
    try {
      this.#signalSource.on(signal, listener);
      this.#attachedSignals.add(signal);
    } catch {
      // Some platforms do not expose every POSIX signal.
    }
  }

  #requestTermination(signal: ForwardedSignal): void {
    if (this.#stopped || this.#terminationRequested) {
      return;
    }
    this.#terminationRequested = true;
    try {
      this.#killChild(signal);
    } catch {
      // The child may have exited between the event and the kill request.
    }
  }
}
