import { defineConfig } from "vitest/config";
import config from "../vitest.config.js";

const measurements = {
  onTestCaseResult(test) {
    for (const result of test.meta().measurements ?? []) console.log(JSON.stringify(result));
  },
};

export default defineConfig({
  ...config,
  test: {
    ...config.test,
    include: ["benchmark/site-batch.js"],
    testTimeout: 300000,
    reporters: ["default", measurements],
  },
});
