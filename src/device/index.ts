import { AdbDevice } from "./adb.ts";
import { MockDevice } from "./mock.ts";
import type { Device } from "./types.ts";

export const DEVICE_MODE: "adb" | "mock" = process.env.OPEN_TOSS_DEVICE === "mock" ? "mock" : "adb";
export const device: Device = DEVICE_MODE === "mock" ? new MockDevice() : new AdbDevice();
export const asMock = () => (device instanceof MockDevice ? device : null);
export const asAdb = () => (device instanceof AdbDevice ? device : null);
