import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Database tests each create their own throwaway database; give migrations time on a cold CI runner.
    hookTimeout: 60_000,
  },
});
