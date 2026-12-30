import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { root } from "./schemas.ts";

export interface Lock { repo: string; sha: string; synced_at: string }
const lockPath = (key: string) => join(root, "sources", `${key}.lock.json`);
export const readLock = (key: string): Lock | undefined => (existsSync(lockPath(key)) ? JSON.parse(readFileSync(lockPath(key), "utf8")) : undefined);
export const writeLock = (key: string, lock: Lock) => writeFileSync(lockPath(key), JSON.stringify(lock, null, 2) + "\n");

const headers = (): Record<string, string> => ({ "user-agent": "openmakerdb-sync", ...(process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}) });

/** Commit SHA at the head of the repository's default branch. */
export async function headSha(repo: string): Promise<string> {
  const res = await fetch(`https://api.github.com/repos/${repo}/commits/HEAD`, { headers: { ...headers(), accept: "application/vnd.github+json" } });
  if (!res.ok) throw new Error(`GitHub ${repo}: HTTP ${res.status}`);
  return ((await res.json()) as { sha: string }).sha;
}

/** Downloads and extracts `repo` at `sha` (cached under .cache/), returning the extracted directory. */
export async function fetchTree(repo: string, sha: string): Promise<string> {
  const dir = join(root, ".cache", `${repo.replace("/", "__")}-${sha.slice(0, 12)}`);
  if (existsSync(join(dir, ".complete"))) return dir;
  mkdirSync(dir, { recursive: true });
  const res = await fetch(`https://codeload.github.com/${repo}/tar.gz/${sha}`, { headers: headers() });
  if (!res.ok) throw new Error(`download ${repo}@${sha}: HTTP ${res.status}`);
  const tgz = join(dir, "src.tar.gz");
  writeFileSync(tgz, Buffer.from(await res.arrayBuffer()));
  execFileSync("tar", ["-xzf", tgz, "-C", dir, "--strip-components=1"]);
  writeFileSync(join(dir, ".complete"), sha);
  return dir;
}
