#!/usr/bin/env node
/**
 * scripts/gen-token.mjs — ensure the auth token exists in $VAULT_STUDIO_HOME
 * (default ~/.vault-studio) and print where it is. Handy for first-time setup
 * and for printing the /login URL. No server is started.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = process.env.VAULT_STUDIO_HOME && process.env.VAULT_STUDIO_HOME.trim() !== ""
  ? path.resolve(process.env.VAULT_STUDIO_HOME)
  : path.join(os.homedir(), ".vault-studio");

fs.mkdirSync(home, { recursive: true });
const tokenPath = path.join(home, "token");

let token;
try {
  token = fs.readFileSync(tokenPath, "utf8").trim();
} catch {
  token = "";
}
if (!token) {
  token = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(tokenPath, token + "\n", { mode: 0o600 });
  fs.chmodSync(tokenPath, 0o600);
  console.log(`Generated a new auth token at ${tokenPath}`);
} else {
  console.log(`Auth token already present at ${tokenPath}`);
}
console.log(`Login URL (default port): http://127.0.0.1:5480/login?token=${token}`);
