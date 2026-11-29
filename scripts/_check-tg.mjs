import { isTelegramConfigured, hasTelegramToken, telegramStatus } from "../src/notifier.js";
console.log("hasToken:", hasTelegramToken());
console.log("configured:", isTelegramConfigured());
console.log("note:", telegramStatus().note || "(已配置)");
