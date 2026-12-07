//! Saves this device's settings (role, server ID, pinned fingerprint, device token)
//! as one JSON file in the app's config folder. The UI owns the shape.
//! TODO(M4): encrypt the device token with Windows DPAPI (spec 7.3).

use std::fs;
use std::io::Write;
use std::path::PathBuf;

use serde_json::Value;

use crate::error::AppError;

const FILE: &str = "device.json";

pub fn load(dir: PathBuf) -> Result<Option<Value>, AppError> {
    let path = dir.join(FILE);
    if !path.exists() {
        return Ok(None);
    }
    let text = fs::read_to_string(&path).map_err(|e| AppError::Storage(e.to_string()))?;
    match serde_json::from_str(&text) {
        Ok(v) => Ok(Some(v)),
        // Damaged, e.g. empty after the PC lost power while saving. Kept aside as device.json.bad for
        // whoever wants to look, and this PC starts as new: it joins the lab again. Failing here instead
        // would leave the app on "Starting..." with no button to get out.
        Err(_) => {
            fs::rename(&path, dir.join(format!("{FILE}.bad"))).map_err(|e| AppError::Storage(e.to_string()))?;
            Ok(None)
        }
    }
}

pub fn save(dir: PathBuf, value: &Value) -> Result<(), AppError> {
    fs::create_dir_all(&dir).map_err(|e| AppError::Storage(e.to_string()))?;
    // Write to a temp file and rename, so a power cut never leaves a half-written file.
    let tmp = dir.join(format!("{FILE}.tmp"));
    let text = serde_json::to_string_pretty(value).map_err(|e| AppError::Storage(e.to_string()))?;
    let mut f = fs::File::create(&tmp).map_err(|e| AppError::Storage(e.to_string()))?;
    f.write_all(text.as_bytes()).map_err(|e| AppError::Storage(e.to_string()))?;
    // On disk before the rename: otherwise a power cut can keep the rename and lose the bytes,
    // leaving an empty device.json (lab PCs are often switched off at the wall).
    f.sync_all().map_err(|e| AppError::Storage(e.to_string()))?;
    drop(f);
    fs::rename(&tmp, dir.join(FILE)).map_err(|e| AppError::Storage(e.to_string()))
}

pub fn clear(dir: PathBuf) -> Result<(), AppError> {
    match fs::remove_file(dir.join(FILE)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(AppError::Storage(e.to_string())),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fresh_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ict-storage-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn saves_and_loads_back() {
        let dir = fresh_dir("round");
        let v = serde_json::json!({ "role": "student" });
        save(dir.clone(), &v).unwrap();
        assert_eq!(load(dir.clone()).unwrap(), Some(v));
        assert!(!dir.join("device.json.tmp").exists());
    }

    #[test]
    fn a_damaged_file_is_kept_aside_and_the_pc_starts_as_new() {
        for (name, bytes) in [("empty", &b""[..]), ("cut", &b"{\"role\":\"stu"[..])] {
            let dir = fresh_dir(name);
            fs::write(dir.join(FILE), bytes).unwrap();
            assert_eq!(load(dir.clone()).unwrap(), None);
            assert!(!dir.join(FILE).exists());
            assert_eq!(fs::read(dir.join("device.json.bad")).unwrap(), bytes);
            // And it can be set up again.
            save(dir.clone(), &serde_json::json!({ "role": "student" })).unwrap();
            assert!(load(dir).unwrap().is_some());
        }
    }
}
