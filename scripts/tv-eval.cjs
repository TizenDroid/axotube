#!/usr/bin/env node
// Runs JavaScript in the YouTube page on a TV through developer access
// (service/devAccess.js) and prints the answer as JSON.
//
//   node scripts/tv-eval.cjs --tv <ip> --pair <code>     pair once; the token is kept in
//                                                        ~/.config/axotube/tv-tokens.json
//   node scripts/tv-eval.cjs --tv <ip> --request         ask the TV and wait for the answer
//   node scripts/tv-eval.cjs --tv <ip> --status | --off
//   node scripts/tv-eval.cjs --tv <ip> 'document.title'
//   node scripts/tv-eval.cjs --tv <ip> --file check.js
//
// The value of the last expression is the answer; a Promise is waited for.
"use strict";

const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { parseArgs } = require("util");

const TOKEN_FILE = path.join(os.homedir(), ".config", "axotube", "tv-tokens.json");

function readTokens() {
  try {
    return JSON.parse(fs.readFileSync(TOKEN_FILE, "utf8"));
  } catch (err) {
    if (err.code === "ENOENT") return {};
    throw err;
  }
}

function saveToken(tv, token) {
  fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true, mode: 0o700 });
  fs.writeFileSync(TOKEN_FILE, JSON.stringify({ ...readTokens(), [tv]: token }, null, 2) + "\n", { mode: 0o600 });
  fs.chmodSync(TOKEN_FILE, 0o600); // mode only counts for a new file
}

function call(tv, port, method, urlPath, body, token) {
  return new Promise((resolve, reject) => {
    const headers = { "Content-Type": "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    const req = http.request({ host: tv, port, method, path: urlPath, headers, timeout: 40000 }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { text += chunk; });
      res.on("end", () => {
        let data;
        try {
          data = JSON.parse(text);
        } catch {
          return reject(new Error(`HTTP ${res.statusCode}: not JSON`));
        }
        if (res.statusCode !== 200) return reject(new Error(data.error || `HTTP ${res.statusCode}`));
        resolve(data);
      });
    });
    req.on("timeout", () => req.destroy(new Error("the TV did not answer")));
    req.on("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

async function main() {
  const { values: opts, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      tv: { type: "string" },
      port: { type: "string", default: "8090" },
      pair: { type: "string" },
      file: { type: "string" },
      request: { type: "boolean" },
      status: { type: "boolean" },
      off: { type: "boolean" },
    },
  });
  if (!opts.tv) throw new Error("--tv <ip> is missing");
  if (opts.pair) {
    const paired = await call(opts.tv, opts.port, "POST", "/api/pair", { code: opts.pair });
    saveToken(opts.tv, paired.token);
    console.log("paired");
    return;
  }
  const token = readTokens()[opts.tv];
  if (!token) throw new Error("not paired: run with --pair <code from the TV> first");
  const api = (method, urlPath, body) => call(opts.tv, opts.port, method, urlPath, body, token);

  if (opts.status) {
    console.log(JSON.stringify(await api("GET", "/api/dev-access")));
    return;
  }
  if (opts.off) {
    console.log(JSON.stringify(await api("POST", "/api/dev-access", { action: "off" })));
    return;
  }
  if (opts.request) {
    let status = await api("POST", "/api/dev-access", { action: "request" });
    if (status.state === "pending") console.error("accept it on the TV...");
    while (status.state === "pending") {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      status = await api("GET", "/api/dev-access");
    }
    if (status.state !== "on") throw new Error("not accepted on the TV");
    console.log("on");
    return;
  }
  const code = opts.file ? fs.readFileSync(opts.file, "utf8") : positionals.join(" ");
  const answer = await api("POST", "/api/dev-access/run", { code });
  if (!answer.ok) throw new Error(answer.error);
  console.log(answer.type === "undefined" ? "undefined" : JSON.stringify(answer.value, null, 2));
}

main().catch((err) => {
  console.error(`[tv-eval] ${err.message}`);
  process.exit(1);
});
