//! Seed the per-instance Minecraft multiplayer list (`servers.dat`).
//!
//! Quick play (`--quickPlayMultiplayer`) boots the client straight onto the
//! beacon's server, but Minecraft never records a quick-played server in the
//! multiplayer list. So a player who disconnects WITHOUT quitting the client
//! lands on an empty server list — the beacon they were just on isn't there to
//! rejoin. Because each instance is hermetic (one beacon = one `--gameDir`),
//! the fix is local and one-shot: before boot, write a `servers.dat` holding
//! just this beacon's server, so the list is never empty.
//!
//! Seed-if-absent, never overwrite: once the file exists the GAME owns it (the
//! player may rename / reorder / remove the entry, and the game writes back the
//! server icon + resource-pack-accept flag on connect). Clobbering it each
//! launch would undo those edits. No advertised address means nothing to seed —
//! the launch falls through to the title screen exactly as quick play does.
//!
//! `servers.dat` is a single UNCOMPRESSED NBT compound (not gzip'd, unlike
//! `level.dat`): `{ servers: [ { name, ip } ] }`. The writer here emits exactly
//! that shape. Strings use Java's modified UTF-8 — the encoding
//! `DataInputStream.readUTF` decodes — so a non-ASCII server name survives the
//! round trip instead of corrupting the file (which the game would then drop,
//! reproducing the empty list this fixes).

use std::fs;
use std::path::Path;

/// The multiplayer-list file at the root of a `--gameDir`.
const SERVERS_FILE: &str = "servers.dat";

// NBT tag ids (the subset `servers.dat` uses).
const TAG_END: u8 = 0;
const TAG_STRING: u8 = 8;
const TAG_LIST: u8 = 9;
const TAG_COMPOUND: u8 = 10;

/// One multiplayer-list entry: a display name and the `host[:port]` to dial.
struct ServerEntry<'a> {
    name: &'a str,
    ip: &'a str,
}

/// Append a length-prefixed modified-UTF-8 string (Java `writeUTF`): a 2-byte
/// big-endian byte length, then the bytes. Modified UTF-8 runs over UTF-16 code
/// units — NUL and U+0080..=U+07FF as two bytes, the rest of the BMP as three,
/// and a supplementary char as its surrogate pair (6 bytes, not standard
/// UTF-8's 4) — which is exactly what Minecraft's `DataInputStream.readUTF`
/// expects. Both NBT names and string payloads use this same encoding.
fn push_mc_string(out: &mut Vec<u8>, s: &str) {
    let mut bytes: Vec<u8> = Vec::new();
    for unit in s.encode_utf16() {
        let mut buf = [0u8; 3];
        let n = match unit {
            0x0001..=0x007F => {
                buf[0] = unit as u8;
                1
            }
            0 | 0x0080..=0x07FF => {
                buf[0] = 0xC0 | (unit >> 6) as u8;
                buf[1] = 0x80 | (unit & 0x3F) as u8;
                2
            }
            _ => {
                buf[0] = 0xE0 | (unit >> 12) as u8;
                buf[1] = 0x80 | ((unit >> 6) & 0x3F) as u8;
                buf[2] = 0x80 | (unit & 0x3F) as u8;
                3
            }
        };
        // The length prefix is a u16; stop on a code-unit boundary before it
        // could overflow. Server names are short, so this never trips in
        // practice — it only keeps a pathological input from producing a file
        // whose declared length wraps.
        if bytes.len() + n > u16::MAX as usize {
            break;
        }
        bytes.extend_from_slice(&buf[..n]);
    }
    out.extend_from_slice(&(bytes.len() as u16).to_be_bytes());
    out.extend_from_slice(&bytes);
}

/// A named `TAG_String`: the id, the tag name, then the string payload.
fn push_string_tag(out: &mut Vec<u8>, name: &str, value: &str) {
    out.push(TAG_STRING);
    push_mc_string(out, name);
    push_mc_string(out, value);
}

/// Encode the `servers.dat` NBT for a server list: an unnamed root compound
/// wrapping a `servers` list of `{ name, ip }` compounds. Uncompressed and
/// big-endian — the exact bytes Minecraft's `ServerList` reads.
fn encode_servers_dat(servers: &[ServerEntry]) -> Vec<u8> {
    let mut out = Vec::new();
    out.push(TAG_COMPOUND);
    push_mc_string(&mut out, ""); // the root compound's (empty) name
    out.push(TAG_LIST);
    push_mc_string(&mut out, "servers");
    out.push(TAG_COMPOUND); // the list's element type
    out.extend_from_slice(&(servers.len() as i32).to_be_bytes());
    for server in servers {
        push_string_tag(&mut out, "name", server.name);
        push_string_tag(&mut out, "ip", server.ip);
        out.push(TAG_END); // end this entry's compound
    }
    out.push(TAG_END); // end the root compound
    out
}

/// Write `servers.dat` for one beacon server into the instance — but only when
/// the instance has no server list yet. A file already on disk is the game's
/// from then on (it may hold the player's edits, icon, and resource-pack flag),
/// so it's left untouched. Best-effort by contract: the caller treats any error
/// as non-fatal, since a missing list never blocks the quick-play join.
fn seed_if_absent(instance_dir: &Path, name: &str, ip: &str) -> Result<(), String> {
    let target = instance_dir.join(SERVERS_FILE);
    if target.exists() {
        return Ok(());
    }
    fs::create_dir_all(instance_dir)
        .map_err(|e| format!("create {}: {e}", instance_dir.display()))?;
    let bytes = encode_servers_dat(&[ServerEntry { name, ip }]);
    fs::write(&target, &bytes).map_err(|e| format!("write {}: {e}", target.display()))
}

/* ── Command ─────────────────────────────────────────────────────────── */

/// Seed this instance's multiplayer list with the beacon's server, so a player
/// who disconnects without quitting the client can rejoin it from the in-game
/// list (quick play alone boots onto the server but records nothing). The
/// frontend calls this right before the launch, only when the manifest
/// advertised a join address. Seed-if-absent, so a list the player later edits
/// is never clobbered.
#[tauri::command]
pub fn server_list_seed(
    app: tauri::AppHandle,
    loadout_id: String,
    name: String,
    address: String,
) -> Result<(), String> {
    let instance_dir = crate::instance::instance_root(&app, &loadout_id)?;
    seed_if_absent(&instance_dir, &name, &address)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// A fresh empty temp dir, isolated per-test by name + pid.
    fn temp_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("beacon-server-list-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn encode_matches_the_servers_dat_nbt_layout() {
        let bytes = encode_servers_dat(&[ServerEntry {
            name: "Hub",
            ip: "play.example.com",
        }]);

        let mut expected: Vec<u8> = Vec::new();
        expected.extend_from_slice(&[TAG_COMPOUND, 0x00, 0x00]); // root, empty name
        expected.extend_from_slice(&[TAG_LIST, 0x00, 0x07]); // list "servers"
        expected.extend_from_slice(b"servers");
        expected.push(TAG_COMPOUND); // element type
        expected.extend_from_slice(&[0x00, 0x00, 0x00, 0x01]); // count = 1
        expected.extend_from_slice(&[TAG_STRING, 0x00, 0x04]); // "name"
        expected.extend_from_slice(b"name");
        expected.extend_from_slice(&[0x00, 0x03]); // len 3
        expected.extend_from_slice(b"Hub");
        expected.extend_from_slice(&[TAG_STRING, 0x00, 0x02]); // "ip"
        expected.extend_from_slice(b"ip");
        expected.extend_from_slice(&[0x00, 0x10]); // len 16
        expected.extend_from_slice(b"play.example.com");
        expected.push(TAG_END); // end entry
        expected.push(TAG_END); // end root

        assert_eq!(bytes, expected);
    }

    #[test]
    fn strings_length_prefix_counts_bytes_not_chars() {
        // "é" (U+00E9) is one char but two modified-UTF-8 bytes (C3 A9).
        let mut out = Vec::new();
        push_mc_string(&mut out, "é");
        assert_eq!(out, vec![0x00, 0x02, 0xC3, 0xA9]);
    }

    #[test]
    fn strings_encode_supplementary_chars_as_surrogate_pairs() {
        // U+1F600 (😀) is a surrogate pair in UTF-16; modified UTF-8 encodes
        // each surrogate as 3 bytes (6 total), NOT standard UTF-8's 4 bytes.
        let mut out = Vec::new();
        push_mc_string(&mut out, "😀");
        assert_eq!(out, vec![0x00, 0x06, 0xED, 0xA0, 0xBD, 0xED, 0xB8, 0x80]);
    }

    #[test]
    fn seed_writes_servers_dat_when_absent() {
        let dir = temp_dir("seed-absent");
        seed_if_absent(&dir, "Hub", "play.example.com").unwrap();
        let written = fs::read(dir.join(SERVERS_FILE)).unwrap();
        assert_eq!(
            written,
            encode_servers_dat(&[ServerEntry {
                name: "Hub",
                ip: "play.example.com",
            }])
        );
    }

    #[test]
    fn seed_leaves_an_existing_list_untouched() {
        let dir = temp_dir("seed-existing");
        let target = dir.join(SERVERS_FILE);
        // Stand in for a list the game has since written (icons, the player's
        // own added servers, reordering): the seed must not touch it.
        fs::write(&target, b"the game owns this now").unwrap();

        seed_if_absent(&dir, "Hub", "play.example.com").unwrap();

        assert_eq!(fs::read(&target).unwrap(), b"the game owns this now");
    }
}
