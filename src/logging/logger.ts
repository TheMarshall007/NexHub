import pino from "pino";
import { config } from "../config.js";

export const logger = pino({
  level: config.logLevel,
  redact: {
    paths: ["*.token", "*.password", "*.rconPassword", "*.env"],
    censor: "[REDACTED]",
  },
  base: { application: "serverdock" },
  timestamp: pino.stdTimeFunctions.isoTime,
});
