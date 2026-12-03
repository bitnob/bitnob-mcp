// Leak check: fails if any tracked file names a card provider, names an
// internal service, or contains a personal email address.
//
// Source of truth: bitnob/bitnob-docs .github/scripts/security.test.mjs.
// When a hash is added or removed there, update every copy of this file
// (bitnob-skills, bitnob-mcp).
//
// Run from the repo root: node --test .github/scripts/leak-check.mjs

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// Names we must not publish are kept as SHA-256 hashes so this public file
// doesn't list them. A term matches a whole word or a part of a snake_case or
// kebab-case word. allowedField is a real API field that has to stay.
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const blockedProviders = new Set(["ecb5468f957a85e634fa1a57d3718def11c5999023443e0ea11d563a3a74040d", "319b44c570a417ff3444896cd4aa77f052b6781773fc2f9aa1f1180ac745005c", "0b70a091c873322561e22ba71032f54e91c9d99dcec4303ed1059d5749e5f6a2", "9c8a26bc246cd7dfaf1ef00191ce5f0f1d20c99ff8609d6bf215a3f641471fae", "c40dc72b0228e5850d8b173ff861a48acfb4a15b37b2849cbb6584bbadbc7907"]);
const blockedServices = new Set(["a30aa4af3c8475781fde9088cf81cb71117c10a77360a55983e362fd591cf487", "2d698b9be7abe83a7b2b19bee937bb1015c55d5cbc5346257c30f25b65a93d03", "eea9fa4c231497178cab482eb3c89be873461752c695c1a17ae6508b98a98e7f"]);
const allowedField = "c53017020a2a8be8fe4aa0a93555cba4cd980fa8d6c9177638f87c727d9570b3";
const personalEmail = /[a-z0-9._%+-]+@((gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|icloud|me|aol|protonmail)\.com|proton\.me)\b/i;

// Every text file that could be published: source, docs, config and data.
const checked = /\.(md|mdx|txt|json|ya?ml|toml|js|mjs|cjs|ts|mts|tsx|py|go|php|rb|sh|env\.example)$/;

export function findBlockedTerm(text, blocked) {
  for (const word of text.toLowerCase().match(/[a-z0-9_-]+/g) ?? []) {
    if (sha256(word) === allowedField) continue;
    const parts = word.split(/[_-]/);
    const pairs = parts.slice(1).flatMap((part, i) => [`${parts[i]}-${part}`, `${parts[i]}_${part}`]);
    const hit = [word, ...parts, ...pairs].find((term) => blocked.has(sha256(term)));
    if (hit) return hit;
  }
  return null;
}

// Tracked files plus new files that aren't ignored, so the check also works
// locally before a commit.
function filesToCheck() {
  return execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" })
    .split("\n")
    .filter((file) => checked.test(file) || /(^|\/)(README|LICENSE|CODEOWNERS)$/.test(file));
}

test("files don't name a provider, name an internal service, or contain a personal email", () => {
  const problems = [];
  for (const file of filesToCheck()) {
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue; // deleted in the working tree
    }
    if (findBlockedTerm(text, blockedProviders)) problems.push(`${file} names a provider`);
    if (findBlockedTerm(text, blockedServices)) problems.push(`${file} names an internal service`);
    if (personalEmail.test(text)) problems.push(`${file} has a personal email`);
  }
  assert.deepEqual(problems, []);
});
