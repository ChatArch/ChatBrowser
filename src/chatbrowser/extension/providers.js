import { azure } from "./azure.js";
import { openai } from "./openai.js";
import { gemini } from "./gemini.js";
import { ultra } from "./ultra.js";

export const providers = [azure, openai, gemini, ultra];

export async function canRead(source) {
  if (!source.permission) return true;
  try {
    return await chrome.permissions.contains(source.permission);
  } catch {
    return false;
  }
}
