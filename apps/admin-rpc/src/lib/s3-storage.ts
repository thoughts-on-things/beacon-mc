// S3 upload engine for backup remotes.
//
// A backup remote is an S3-compatible bucket (AWS S3, Cloudflare R2,
// Backblaze B2, Wasabi, MinIO, …). This module turns a stored remote
// into an `S3Client` and either uploads a finished archive to it or
// runs a lightweight connectivity check. `@aws-sdk/lib-storage`'s
// `Upload` streams the tarball and switches to a multipart upload on
// its own for archives past the single-PUT ceiling: a multi-GB world
// uploads without being buffered in memory.

import { createReadStream } from "node:fs";
import {
  GetObjectCommand,
  ListObjectsV2Command,
  S3Client,
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import type { BackupRemote } from "@beacon/shared/backup-remotes-service";
import {
  isSnapshotManifestFile,
  parseSnapshotManifest,
  type SnapshotManifest,
} from "@beacon/shared/snapshot-manifest";

// Backstop against a wedged transfer, not an expected ceiling: mirrors
// the archive timeout in backup.ts.
const UPLOAD_TIMEOUT_MS = 30 * 60 * 1000;

function makeClient(remote: BackupRemote): S3Client {
  return new S3Client({
    // The SDK requires a region string. A custom endpoint (R2/B2/MinIO)
    // mostly ignores it: "auto" is what R2 expects; real AWS needs a
    // genuine region, so fall back to us-east-1 there.
    region: remote.region || (remote.endpoint ? "auto" : "us-east-1"),
    endpoint: remote.endpoint || undefined,
    // Path-style addressing is the compatibility default for non-AWS
    // endpoints (MinIO/Ceph need it; R2/Wasabi/B2 accept it).
    forcePathStyle: Boolean(remote.endpoint),
    credentials: {
      accessKeyId: remote.accessKeyId,
      secretAccessKey: remote.secretAccessKey,
    },
  });
}

// The object key a backup file is written to: the remote's prefix
// joined onto the file name, with stray slashes collapsed.
export function s3ObjectKey(remote: BackupRemote, fileName: string): string {
  return [remote.prefix, fileName]
    .flatMap((s) => s.split("/"))
    .map((s) => s.trim())
    .filter(Boolean)
    .join("/");
}

// Uploads one local archive to one remote. Throws on failure so the
// caller can log it per-remote.
export async function s3UploadBackup(input: {
  remote: BackupRemote;
  localPath: string;
  fileName: string;
}): Promise<void> {
  const { remote, localPath, fileName } = input;
  const client = makeClient(remote);
  try {
    const upload = new Upload({
      client,
      params: {
        Bucket: remote.bucket,
        Key: s3ObjectKey(remote, fileName),
        Body: createReadStream(localPath),
        ContentType: "application/gzip",
      },
    });
    const timer = setTimeout(() => {
      void upload.abort();
    }, UPLOAD_TIMEOUT_MS);
    try {
      await upload.done();
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    throw new Error(s3ErrorMessage(err));
  } finally {
    client.destroy();
  }
}

// Verifies a remote's credentials by listing one object: proves the
// key works and the bucket is reachable, without depending on the
// prefix folder existing yet.
export async function s3TestRemote(
  remote: BackupRemote,
): Promise<{ ok: boolean; message: string }> {
  const client = makeClient(remote);
  try {
    await client.send(
      new ListObjectsV2Command({ Bucket: remote.bucket, MaxKeys: 1 }),
    );
    return {
      ok: true,
      message: `Connected: bucket "${remote.bucket}" is reachable.`,
    };
  } catch (err) {
    return { ok: false, message: s3ErrorMessage(err) };
  } finally {
    client.destroy();
  }
}

// Discovers the snapshots that live in a remote bucket by listing + reading
// every `*.snapshot.json` sidecar object. This is the fresh-host recovery
// entry point: it needs only the S3 credentials (no repo password), so an
// admin can browse what's recoverable before committing the password. Newest
// first; corrupt sidecars are skipped, not fatal.
export async function s3ListManifests(
  remote: BackupRemote,
): Promise<SnapshotManifest[]> {
  const client = makeClient(remote);
  const prefix = remote.prefix.replace(/^\/+|\/+$/g, "");
  try {
    const keys: string[] = [];
    let token: string | undefined;
    do {
      const res = await client.send(
        new ListObjectsV2Command({
          Bucket: remote.bucket,
          Prefix: prefix ? `${prefix}/` : undefined,
          ContinuationToken: token,
        }),
      );
      for (const obj of res.Contents ?? []) {
        if (obj.Key && isSnapshotManifestFile(obj.Key)) keys.push(obj.Key);
      }
      token = res.IsTruncated ? res.NextContinuationToken : undefined;
    } while (token);

    const manifests: SnapshotManifest[] = [];
    for (const key of keys) {
      try {
        const got = await client.send(
          new GetObjectCommand({ Bucket: remote.bucket, Key: key }),
        );
        const body = await got.Body?.transformToString("utf8");
        const parsed = body ? parseSnapshotManifest(body) : null;
        if (parsed) manifests.push(parsed);
      } catch {
        // Unreadable/corrupt sidecar: skip it, keep listing the rest.
      }
    }
    manifests.sort((a, b) => b.createdAt - a.createdAt);
    return manifests;
  } catch (err) {
    throw new Error(s3ErrorMessage(err));
  } finally {
    client.destroy();
  }
}

// Downloads one snapshot's manifest sidecar by id (used by the remote restore
// to seed the local sidecar). Returns null if it isn't there.
export async function s3GetManifest(
  remote: BackupRemote,
  manifestFileName: string,
): Promise<SnapshotManifest | null> {
  const client = makeClient(remote);
  try {
    const got = await client.send(
      new GetObjectCommand({
        Bucket: remote.bucket,
        Key: s3ObjectKey(remote, manifestFileName),
      }),
    );
    const body = await got.Body?.transformToString("utf8");
    return body ? parseSnapshotManifest(body) : null;
  } catch {
    return null;
  } finally {
    client.destroy();
  }
}

// AWS SDK errors carry a `name` (e.g. NoSuchBucket, InvalidAccessKeyId,
// SignatureDoesNotMatch) that is more actionable than the raw message.
function s3ErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    const name = err.name && err.name !== "Error" ? `${err.name}: ` : "";
    return `${name}${err.message}`.slice(0, 300);
  }
  return String(err).slice(0, 300);
}
