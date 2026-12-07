import { afterAll, beforeEach } from "vitest";
import { applyTestEnv } from "./test-env";

applyTestEnv();

const { resetState, closeAll } = await import("../helpers/db");

beforeEach(async () => {
  await resetState();
});

afterAll(async () => {
  await closeAll();
});
