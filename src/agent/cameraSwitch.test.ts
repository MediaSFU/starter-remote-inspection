import { pickCamera, quietParameters, readSdkCamera, sdkCamera, switchToNextCamera, cameraSwitchMessage } from "./cameraSwitch.ts";

/* A small model of the SDK's camera functions, faithful to what matters here: every switch turns the camera OFF
   first (clickVideo), then opens the new camera; when that fails it alerts and leaves the camera off. */
type Device = { deviceId: string; facing?: "user" | "environment"; opens: boolean; opensOnce?: boolean };

function fakeRoom(devices: Device[], startOn = "cam1", options: { lateAltMs?: number } = {}) {
  const shown = jest.fn();
  const bag: Record<string, any> = {
    videoAlreadyOn: false,
    localStreamVideo: null,
    userDefaultVideoInputDevice: startOn,
    defVideoID: "",
    currentFacingMode: "user",
    showAlert: shown,
  };
  bag.updateUserDefaultVideoInputDevice = (v: string) => { bag.userDefaultVideoInputDevice = v; };
  bag.updatePrevVideoInputDevice = (v: string) => { bag.prevVideoInputDevice = v; };
  bag.getUpdatedAllParams = () => bag;

  const track = (deviceId: string) => ({ readyState: "live", enabled: true, getSettings: () => ({ deviceId }), stop() { this.readyState = "ended"; } });
  const open = (deviceId: string) => {
    const device = devices.find((d) => d.deviceId === deviceId);
    if (!device || !device.opens) return false;
    if (device.opensOnce) device.opens = false;
    bag.localStreamVideo = { getVideoTracks: () => [current] };
    current = track(deviceId);
    bag.videoAlreadyOn = true;
    return true;
  };
  let current: any = null;
  const off = () => { current?.stop(); bag.videoAlreadyOn = false; };

  const clickVideo = jest.fn(async ({ parameters }: any) => {
    if (bag.videoAlreadyOn) return off();
    const preferred = parameters.userDefaultVideoInputDevice;
    if ((preferred && open(preferred)) || devices.some((d) => d.opens && open(d.deviceId))) return undefined;
    parameters.showAlert({ message: "Allow access to your camera", type: "danger" });
    return undefined;
  });
  const switchUserVideo = jest.fn(async ({ videoPreference, checkoff, parameters }: any) => {
    if (!checkoff) await clickVideo({ parameters });
    if (!open(videoPreference)) parameters.showAlert({ message: "Error switching; not accessible", type: "danger" });
  });
  const switchVideo = jest.fn(async ({ videoPreference, parameters }: any) => {
    if (!bag.videoAlreadyOn) return parameters.showAlert({ message: "Please turn on your video before switching.", type: "danger" });
    if (!bag.defVideoID) bag.defVideoID = bag.userDefaultVideoInputDevice || "default";
    if (videoPreference === bag.defVideoID) return undefined; // the SDK ignores its first default camera
    bag.userDefaultVideoInputDevice = videoPreference;
    return switchUserVideo({ videoPreference, checkoff: false, parameters });
  });
  const switchVideoAlt = jest.fn(async ({ parameters }: any) => {
    if (!bag.videoAlreadyOn) return parameters.showAlert({ message: "Please turn on your video before switching.", type: "danger" });
    const want = bag.currentFacingMode === "environment" ? "user" : "environment";
    await clickVideo({ parameters });
    const target = devices.find((d) => d.facing === want && d.opens);
    const finish = () => {
      if (target && open(target.deviceId)) bag.currentFacingMode = want;
      else parameters.showAlert({ message: "Error switching; not accessible", type: "danger" });
    };
    // The SDK's back-camera retries are not awaited: the outcome can land after the call returns.
    if (options.lateAltMs) setTimeout(finish, options.lateAltMs); else finish();
    return undefined;
  });

  open(startOn);
  const fns = { clickVideo, switchUserVideo, switchVideo, switchVideoAlt };
  const camera = sdkCamera(() => bag.getUpdatedAllParams(), fns, { settleMs: 200, pollMs: 5 });
  const sdkCalls = () => clickVideo.mock.calls.length + switchUserVideo.mock.calls.length + switchVideo.mock.calls.length + switchVideoAlt.mock.calls.length;
  return { bag, fns, camera, shown, sdkCalls, publishing: () => readSdkCamera(bag) };
}

const list = (devices: Device[]) => async () => devices.map(({ deviceId }) => ({ deviceId }));
const laptop = (): Device[] => [{ deviceId: "cam1", opens: true }];
const twoDesk = (): Device[] => [{ deviceId: "cam1", opens: true }, { deviceId: "cam2", opens: true }];

describe("flip button (switchToNextCamera)", () => {
  test.each([0, 1])("%i camera(s): the SDK is never called and the camera stays on", async (n) => {
    const devices = laptop();
    const room = fakeRoom(devices);
    const outcome = await switchToNextCamera({ listCameras: async () => devices.slice(0, n), isPhone: true, camera: room.camera });
    expect(outcome).toEqual({ ok: false, reason: "single-camera", live: true });
    expect(room.sdkCalls()).toBe(0);
    expect(room.publishing()).toEqual({ on: true, deviceId: "cam1" });
    expect(cameraSwitchMessage(outcome)).toBe("This device has one camera.");
  });

  test("cameras listed before permission (no deviceId) count as none", async () => {
    const room = fakeRoom(laptop());
    const outcome = await switchToNextCamera({ listCameras: async () => [{ deviceId: "" }, { deviceId: "" }], isPhone: false, camera: room.camera });
    expect(outcome.reason).toBe("single-camera");
    expect(room.sdkCalls()).toBe(0);
  });

  test("camera off: nothing is attempted", async () => {
    const room = fakeRoom(twoDesk());
    room.bag.videoAlreadyOn = false;
    const outcome = await switchToNextCamera({ listCameras: list(twoDesk()), isPhone: false, camera: room.camera });
    expect(outcome.reason).toBe("camera-off");
    expect(room.sdkCalls()).toBe(0);
  });

  test("desktop with two cameras moves to the next by deviceId and never calls switchVideoAlt", async () => {
    const devices = twoDesk();
    const room = fakeRoom(devices);
    const outcome = await switchToNextCamera({ listCameras: list(devices), isPhone: false, camera: room.camera });
    expect(outcome).toEqual({ ok: true, method: "device", live: true });
    expect(room.fns.switchVideoAlt).not.toHaveBeenCalled();
    expect(room.publishing()).toEqual({ on: true, deviceId: "cam2" });
  });

  test("a failed switch leaves the original camera publishing (laptop with an IR camera that cannot open)", async () => {
    const devices: Device[] = [{ deviceId: "cam1", opens: true }, { deviceId: "ir", opens: false }];
    const room = fakeRoom(devices);
    const outcome = await switchToNextCamera({ listCameras: list(devices), isPhone: false, camera: room.camera });
    expect(outcome).toEqual({ ok: false, reason: "failed", live: true, restored: "previous" });
    expect(room.publishing()).toEqual({ on: true, deviceId: "cam1" });
    expect(room.shown).not.toHaveBeenCalled(); // SDK alerts are captured, the engine shows a calm line instead
    expect(cameraSwitchMessage(outcome)).toBe("That camera could not start, so your current camera stays on.");
  });

  test("when the previous camera cannot reopen either, the default camera is used", async () => {
    const devices: Device[] = [{ deviceId: "cam1", opens: true, opensOnce: true }, { deviceId: "ir", opens: false }, { deviceId: "usb", opens: true }];
    const room = fakeRoom(devices);
    room.bag.userDefaultVideoInputDevice = "cam1";
    const outcome = await pickCamera(room.camera, "ir");
    expect(outcome).toMatchObject({ ok: false, live: true, restored: "default" });
    expect(room.publishing()).toEqual({ on: true, deviceId: "usb" });
  });

  test("phone flips front/back first", async () => {
    const devices: Device[] = [{ deviceId: "front", facing: "user", opens: true }, { deviceId: "back", facing: "environment", opens: true }];
    const room = fakeRoom(devices, "front");
    const outcome = await switchToNextCamera({ listCameras: list(devices), isPhone: true, camera: room.camera });
    expect(outcome).toEqual({ ok: true, method: "facing", live: true });
    expect(room.publishing().deviceId).toBe("back");
  });

  test("phone: the back camera arriving after switchVideoAlt returns still counts", async () => {
    const devices: Device[] = [{ deviceId: "front", facing: "user", opens: true }, { deviceId: "back", facing: "environment", opens: true }];
    const room = fakeRoom(devices, "front", { lateAltMs: 40 });
    const outcome = await switchToNextCamera({ listCameras: list(devices), isPhone: true, camera: room.camera });
    expect(outcome).toEqual({ ok: true, method: "facing", live: true });
    expect(room.publishing().deviceId).toBe("back");
  });

  test("phone: a failed facing flip restores the front camera, then moves to the next camera by deviceId", async () => {
    // Cameras that do not report which way they face: the facing flip fails, cycling by deviceId works.
    const devices: Device[] = [{ deviceId: "camA", opens: true }, { deviceId: "camB", opens: true }];
    const room = fakeRoom(devices, "camA");
    const outcome = await switchToNextCamera({ listCameras: list(devices), isPhone: true, camera: room.camera });
    expect(room.fns.switchVideoAlt).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({ ok: true, method: "device", live: true });
    expect(room.publishing()).toEqual({ on: true, deviceId: "camB" });
  });

  test("phone: when nothing else opens, the visitor ends on the camera they started with", async () => {
    const devices: Device[] = [{ deviceId: "front", facing: "user", opens: true }, { deviceId: "back", facing: "environment", opens: false }];
    const room = fakeRoom(devices, "front");
    const outcome = await switchToNextCamera({ listCameras: list(devices), isPhone: true, camera: room.camera });
    expect(outcome).toMatchObject({ ok: false, reason: "failed", live: true, restored: "previous" });
    expect(room.publishing()).toEqual({ on: true, deviceId: "front" });
  });
});

describe("camera picker (pickCamera)", () => {
  test("picking the camera in use does nothing", async () => {
    const room = fakeRoom(twoDesk());
    await expect(pickCamera(room.camera, "cam1")).resolves.toEqual({ ok: true, reason: "same-camera", live: true });
    expect(room.sdkCalls()).toBe(0);
    expect(room.publishing()).toEqual({ on: true, deviceId: "cam1" });
  });

  test("picking another camera publishes it", async () => {
    const room = fakeRoom(twoDesk());
    await expect(pickCamera(room.camera, "cam2")).resolves.toEqual({ ok: true, method: "device", live: true });
    expect(room.publishing().deviceId).toBe("cam2");
  });

  test("picking back the first camera works although switchVideo ignores its first default", async () => {
    const room = fakeRoom(twoDesk());
    await pickCamera(room.camera, "cam2");
    await expect(pickCamera(room.camera, "cam1")).resolves.toMatchObject({ ok: true });
    expect(room.publishing().deviceId).toBe("cam1");
  });

  test("a camera that cannot open leaves the current one on", async () => {
    const devices: Device[] = [{ deviceId: "cam1", opens: true }, { deviceId: "busy", opens: false }];
    const room = fakeRoom(devices);
    await expect(pickCamera(room.camera, "busy")).resolves.toMatchObject({ ok: false, live: true, restored: "previous" });
    expect(room.publishing()).toEqual({ on: true, deviceId: "cam1" });
  });

  test("an SDK error mid-switch still ends with the camera on", async () => {
    const room = fakeRoom(twoDesk());
    room.fns.switchVideo.mockImplementationOnce(async ({ parameters }: any) => {
      await room.fns.clickVideo({ parameters });
      throw new Error("transport closed");
    });
    await expect(pickCamera(room.camera, "cam2")).resolves.toMatchObject({ ok: false, live: true, restored: "previous" });
    expect(room.publishing()).toEqual({ on: true, deviceId: "cam1" });
  });
});

test("quietParameters captures SDK alerts, including through refreshed parameters", () => {
  const shown = jest.fn();
  const bag: Record<string, any> = { showAlert: shown };
  bag.getUpdatedAllParams = () => bag;
  const onFail = jest.fn();
  const quiet = quietParameters(() => bag, onFail);
  quiet.showAlert({ type: "success" });
  expect(onFail).not.toHaveBeenCalled();
  quiet.getUpdatedAllParams().showAlert({ message: "No back camera", type: "danger" });
  expect(onFail).toHaveBeenCalledTimes(1);
  expect(shown).not.toHaveBeenCalled();
});
