/**
 * Camera switching that never leaves the customer without a camera.
 *
 * Why: the SDK's switchVideoAlt / switchVideo turn the camera OFF first (clickVideo), then open the new camera. When
 * that fails (a laptop has no back camera; a listed camera is an IR or virtual camera that cannot open) nothing turns
 * the old camera back on, and the room is left with no video.
 *
 * Rules:
 * - 0 or 1 camera: nothing to switch to. The SDK is never called.
 * - Picking the camera already in use: nothing to do. The SDK is never called.
 * - Desktops: there is no front/back, so the next camera by deviceId. switchVideoAlt is never called.
 * - Phones: front/back (switchVideoAlt) first; if the camera did not change, the next camera by deviceId.
 * - After every attempt: if no live camera is publishing, re-publish the camera that was live before; if that fails,
 *   the default camera.
 *
 * Kept free of SDK imports: the SDK functions are passed in, so every path can be tested.
 */
export type CameraSwitchReason = "single-camera" | "not-connected" | "camera-off" | "failed" | "same-camera";

export interface CameraSwitchResult {
  ok: boolean;
  reason?: CameraSwitchReason;
  method?: "facing" | "device";
  /** Set when a switch failed and the camera was put back: "previous" camera or the "default" camera. */
  restored?: "previous" | "default";
  /** False only when even the restore could not bring a camera back. */
  live?: boolean;
}

export interface CameraState {
  on: boolean;
  deviceId: string;
}

type SdkFn = (options: Record<string, any>) => Promise<unknown>;
export interface SdkVideoFns {
  switchVideoAlt: SdkFn;
  switchVideo: SdkFn;
  switchUserVideo: SdkFn;
  clickVideo: SdkFn;
}

export interface SdkCameraOptions {
  sleep?: (ms: number) => Promise<void>;
  /** How long to wait for a camera to come up after an attempt (the SDK's back-camera retries are not awaited). */
  settleMs?: number;
  pollMs?: number;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The camera the room is publishing: on only with videoAlreadyOn and a live, enabled local video track. */
export function readSdkCamera(params: Record<string, any> | null | undefined): CameraState {
  const track = params?.localStreamVideo?.getVideoTracks?.()[0];
  const on = Boolean(params?.videoAlreadyOn && track && track.readyState === "live" && track.enabled !== false);
  return { on, deviceId: on ? track.getSettings?.().deviceId || "" : "" };
}

/** Video inputs with a deviceId (none before camera permission). */
export async function listVideoInputs(): Promise<Array<{ deviceId: string; label: string }>> {
  const md = typeof navigator === "undefined" ? undefined : navigator.mediaDevices;
  if (!md?.enumerateDevices) return [];
  const devices = await md.enumerateDevices();
  return devices
    .filter((device) => device.kind === "videoinput" && device.deviceId)
    .map((device) => ({ deviceId: device.deviceId, label: device.label }));
}

/** A phone or tablet: a mobile browser, or a coarse primary pointer with touch. Touch-screen laptops have a fine
 *  primary pointer, so they count as desktops. */
export function isPhoneLike(): boolean {
  if (typeof navigator === "undefined") return false;
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "")) return true;
  const coarse = typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia("(pointer: coarse)").matches;
  return coarse && (navigator.maxTouchPoints || 0) > 0;
}

/**
 * SDK parameters with alerts captured instead of shown: any alert that is not a success calls onFail.
 * getUpdatedAllParams keeps the capture, since the SDK refreshes its parameters mid-call.
 */
export function quietParameters(
  getParams: () => Record<string, any>,
  onFail: () => void,
  overrides: Record<string, any> = {}
): Record<string, any> {
  const showAlert = (options?: { type?: string }) => {
    if (!options || options.type !== "success") onFail();
  };
  const wrap = (parameters: Record<string, any>, extra: Record<string, any>): Record<string, any> => {
    const wrapped: Record<string, any> = { ...parameters, ...extra, showAlert };
    wrapped.getUpdatedAllParams = () => wrap(getParams(), {});
    return wrapped;
  };
  return wrap(getParams(), overrides);
}

/** Run an SDK helper with its alerts captured; resolves false when it reported a failure. Errors pass through. */
export async function runWithoutSdkAlert(
  base: Record<string, any>,
  run: (parameters: Record<string, any>) => Promise<unknown>
): Promise<boolean> {
  let failed = false;
  const fresh = () => (base.getUpdatedAllParams ? base.getUpdatedAllParams() : base);
  await run(quietParameters(fresh, () => { failed = true; }));
  return !failed;
}

/** Resolves true once a live camera is publishing; false on a reported failure with no camera, or on timeout. */
async function waitForCamera(
  read: () => CameraState,
  failed: () => boolean,
  timeoutMs: number,
  pollMs: number,
  sleep: (ms: number) => Promise<void>
): Promise<boolean> {
  for (let waited = 0; ; waited += pollMs) {
    if (read().on) return true;
    if (failed() || waited >= timeoutMs) return false;
    await sleep(pollMs);
  }
}

/**
 * Camera operations on a live SDK parameter bag. getParams must return fresh parameters (the SDK keeps them in refs,
 * so getUpdatedAllParams() is current).
 */
export function sdkCamera(getParams: () => Record<string, any>, fns: SdkVideoFns, options: SdkCameraOptions = {}) {
  const sleep = options.sleep || defaultSleep;
  const settleMs = options.settleMs ?? 4000;
  const pollMs = options.pollMs ?? 150;
  const read = () => readSdkCamera(getParams());
  const fn = (name: keyof SdkVideoFns): SdkFn => {
    const own = getParams()?.[name];
    return typeof own === "function" ? own : fns[name];
  };

  /* Put a camera back: deviceId re-publishes that exact camera, "" the browser's default camera. */
  const turnOn = async (deviceId: string): Promise<boolean> => {
    let failed = false;
    const onFail = () => { failed = true; };
    try {
      const params = getParams();
      // The SDK still thinks the camera is on, but the track is gone: turn it off first so it can be turned on.
      if (params.videoAlreadyOn && !readSdkCamera(params).on) {
        await fn("clickVideo")({ parameters: quietParameters(getParams, onFail) });
        failed = false;
      }
      if (deviceId) {
        getParams().updateUserDefaultVideoInputDevice?.(deviceId);
        // checkoff: the camera is already off, so open this exact camera and publish it without another toggle.
        await fn("switchUserVideo")({ videoPreference: deviceId, checkoff: true, parameters: quietParameters(getParams, onFail) });
      } else {
        getParams().updateUserDefaultVideoInputDevice?.("");
        await fn("clickVideo")({ parameters: quietParameters(getParams, onFail, { userDefaultVideoInputDevice: "" }) });
      }
    } catch {
      failed = true;
    }
    return waitForCamera(read, () => failed, settleMs, pollMs, sleep);
  };

  /* One attempt, then the restore rule. */
  const attemptWithRestore = async (
    attempt: (parameters: Record<string, any>) => Promise<unknown>
  ): Promise<{ live: boolean; moved: boolean; restored?: "previous" | "default" }> => {
    const before = read();
    let failed = false;
    try {
      await attempt(quietParameters(getParams, () => { failed = true; }));
    } catch {
      failed = true;
    }
    if (await waitForCamera(read, () => failed, settleMs, pollMs, sleep)) {
      const now = read();
      return { live: true, moved: Boolean(now.deviceId) && now.deviceId !== before.deviceId };
    }
    if (before.deviceId && (await turnOn(before.deviceId))) return { live: true, moved: false, restored: "previous" };
    if (await turnOn("")) return { live: true, moved: false, restored: "default" };
    return { live: false, moved: false };
  };

  const flipFacing = () => attemptWithRestore((parameters) => fn("switchVideoAlt")({ parameters }));

  const selectDevice = async (deviceId: string) => {
    const first = await attemptWithRestore((parameters) => fn("switchVideo")({ videoPreference: deviceId, parameters }));
    if (first.moved || first.restored || !first.live || read().deviceId === deviceId) return first;
    // switchVideo ignores a pick equal to its first default camera; ask for the camera directly.
    return attemptWithRestore((parameters) => {
      const params = getParams();
      params.updatePrevVideoInputDevice?.(params.userDefaultVideoInputDevice);
      params.updateUserDefaultVideoInputDevice?.(deviceId);
      return fn("switchUserVideo")({ videoPreference: deviceId, checkoff: false, parameters });
    });
  };

  return { read, turnOn, flipFacing, selectDevice };
}

type Outcome = { live: boolean; moved: boolean; restored?: "previous" | "default" };
const result = (outcome: Outcome, method: "facing" | "device"): CameraSwitchResult => (outcome.moved
  ? { ok: true, method, live: true }
  : { ok: false, reason: "failed", live: outcome.live, ...(outcome.restored ? { restored: outcome.restored } : {}) });

export interface NextCameraDeps {
  listCameras: () => Promise<Array<{ deviceId: string }>>;
  isPhone: boolean;
  camera: Pick<ReturnType<typeof sdkCamera>, "read" | "flipFacing" | "selectDevice">;
}

/** The flip button: move to another camera, or explain calmly why not. Ends on a working camera either way. */
export async function switchToNextCamera(deps: NextCameraDeps): Promise<CameraSwitchResult> {
  const before = deps.camera.read();
  if (!before.on) return { ok: false, reason: "camera-off", live: false };
  let cameras: Array<{ deviceId: string }> = [];
  try {
    cameras = (await deps.listCameras()).filter((camera) => Boolean(camera?.deviceId));
  } catch {
    cameras = [];
  }
  if (cameras.length < 2) return { ok: false, reason: "single-camera", live: true };

  if (deps.isPhone) {
    const flipped = await deps.camera.flipFacing();
    if (flipped.moved) return result(flipped, "facing");
    if (!flipped.live) return result(flipped, "facing");
  }
  const current = deps.camera.read().deviceId || before.deviceId;
  const index = cameras.findIndex((camera) => camera.deviceId === current);
  const next = cameras[(index + 1) % cameras.length];
  if (!next || next.deviceId === current) return { ok: false, reason: "failed", live: deps.camera.read().on };
  return result(await deps.camera.selectDevice(next.deviceId), "device");
}

/** The camera picker: publish this camera, or keep the current one if it cannot open. */
export async function pickCamera(
  camera: Pick<ReturnType<typeof sdkCamera>, "read" | "selectDevice">,
  deviceId: string
): Promise<CameraSwitchResult> {
  const before = camera.read();
  if (!before.on) return { ok: false, reason: "camera-off", live: false };
  if (!deviceId || deviceId === before.deviceId) return { ok: true, reason: "same-camera", live: true };
  return result(await camera.selectDevice(deviceId), "device");
}

/** Calm copy for a result that did not switch. */
export function cameraSwitchMessage(outcome: CameraSwitchResult): string {
  if (outcome.ok) return "";
  if (outcome.reason === "single-camera") return "This device has one camera.";
  if (outcome.reason === "camera-off") return "Turn your camera on first.";
  if (outcome.reason === "not-connected") return "Please connect first.";
  if (outcome.live === false) return "The camera stopped. Turn it on again to continue.";
  return "That camera could not start, so your current camera stays on.";
}
