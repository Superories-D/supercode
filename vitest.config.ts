import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    include: ["tests/**/*.test.{ts,tsx}"],
    // Native Git and ACL checks spawn Windows processes; bound contention.
    ...(process.platform === "win32" ? { maxWorkers: 4, testTimeout: 15000 } : {}),
  },
});
