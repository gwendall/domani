import { getToken } from "../config.js";
import { blank, fail, jsonOut } from "../ui.js";

function maskKey(key: string): string {
  if (key.length <= 16) return `${key.slice(0, 4)}...${key.slice(-4)}`;
  return `${key.slice(0, 12)}...${key.slice(-4)}`;
}

export function token(options: { json?: boolean; reveal?: boolean }): void {
  const key = getToken();
  if (!key) {
    blank();
    fail("Not logged in", { hint: "Run 'domani login' first", code: "auth_required", json: options.json });
  }

  // Mask by default in ALL output modes (TTY, non-TTY, and --json) so piped
  // captures, CI logs, and AI agent outputs never accidentally dump secrets.
  if (!options.reveal) {
    const masked = maskKey(key!);
    if (options.json) {
      jsonOut({ token: masked, masked: true, hint: "Run 'domani token --reveal' to print the full key." });
    } else {
      console.log(masked);
      console.log("Run 'domani token --reveal' to print the full key.");
    }
    return;
  }

  if (options.json) {
    jsonOut({ token: key, masked: false });
  } else {
    console.log(key);
  }
}
