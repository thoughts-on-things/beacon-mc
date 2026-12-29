// Beacon and the server run as different users in the all-in-one image and
// share the data directory through a group. The umask covers most files, but
// not all: Minecraft saves level.dat and player data through temp files that
// Java creates as 0600, and a restored backup keeps whatever modes it was
// captured with. Only a file's owner can open it up, so each user does its own.

import { execFile } from "node:child_process";

export type FileOwner = { uid: number; gid: number };

const TIMEOUT_MS = 5 * 60_000;

/**
 * Give the group the access the owner has to every file under `paths` that
 * `owner` owns. Runs as `owner`, so it can't touch anybody else's files.
 * Best effort: the server may be deleting files meanwhile, so whoever needs a
 * file still handles not being able to read it.
 */
export function shareOwnedFiles(paths: readonly string[], owner: FileOwner): Promise<void> {
  const args = [
    ...paths,
    ...["-user", String(owner.uid)],
    ...["(", "-type", "d", "!", "-perm", "-g=rwx", "-o", "-type", "f", "!", "-perm", "-g=rw", ")"],
    ...["-exec", "chmod", "g+rwX", "{}", "+"],
  ];
  // Switching user takes a capability; running as ourselves must not need it.
  const identity = owner.uid === process.getuid?.() ? {} : owner;
  return new Promise((resolve) => {
    execFile("find", args, { ...identity, timeout: TIMEOUT_MS }, () => resolve());
  });
}
