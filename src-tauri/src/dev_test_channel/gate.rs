use std::fmt;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

pub const DEV_TEST_CHANNEL_ENV: &str = "BAT_DEV_TEST_CHANNEL";
pub const TAURI_DATA_DIR_ENV: &str = crate::app_data::TAURI_DATA_DIR_ENV;
pub const CHANNEL_INFO_FILENAME: &str = "dev-test-channel.json";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GateRejection {
    MissingChannelEnv,
    InvalidChannelEnv(String),
    MissingDataDirEnv,
    DataDirNotFound(PathBuf),
    DataDirNotDirectory(PathBuf),
}

impl fmt::Display for GateRejection {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::MissingChannelEnv => write!(f, "{DEV_TEST_CHANNEL_ENV} is not set"),
            Self::InvalidChannelEnv(val) => {
                write!(f, "{DEV_TEST_CHANNEL_ENV} must be \"1\" (got \"{val}\")")
            }
            Self::MissingDataDirEnv => write!(f, "{TAURI_DATA_DIR_ENV} is not set"),
            Self::DataDirNotFound(path) => {
                write!(f, "{TAURI_DATA_DIR_ENV} does not exist: {}", path.display())
            }
            Self::DataDirNotDirectory(path) => {
                write!(
                    f,
                    "{TAURI_DATA_DIR_ENV} is not a directory: {}",
                    path.display()
                )
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuntimeGateConfig {
    pub data_dir: PathBuf,
}

pub fn evaluate_runtime_gate(
    channel_env: Option<&str>,
    data_dir_env: Option<&str>,
) -> Result<RuntimeGateConfig, GateRejection> {
    let channel_raw = channel_env.map(str::trim).unwrap_or("");
    if channel_raw.is_empty() {
        return Err(GateRejection::MissingChannelEnv);
    }
    if channel_raw != "1" {
        return Err(GateRejection::InvalidChannelEnv(channel_raw.to_string()));
    }

    let data_dir_raw = data_dir_env.map(str::trim).unwrap_or("");
    if data_dir_raw.is_empty() {
        return Err(GateRejection::MissingDataDirEnv);
    }

    let data_dir = PathBuf::from(data_dir_raw);
    if !data_dir.exists() {
        return Err(GateRejection::DataDirNotFound(data_dir));
    }
    if !data_dir.is_dir() {
        return Err(GateRejection::DataDirNotDirectory(data_dir));
    }

    Ok(RuntimeGateConfig { data_dir })
}

pub fn evaluate_runtime_gate_from_env() -> Result<RuntimeGateConfig, GateRejection> {
    let channel_env = std::env::var(DEV_TEST_CHANNEL_ENV).ok();
    let data_dir_env = std::env::var(TAURI_DATA_DIR_ENV).ok();
    evaluate_runtime_gate(channel_env.as_deref(), data_dir_env.as_deref())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreInitGateSnapshot {
    decision: Result<RuntimeGateConfig, GateRejection>,
}

impl PreInitGateSnapshot {
    #[allow(dead_code)]
    pub fn capture(channel_env: Option<&str>, data_dir_env: Option<&str>) -> Self {
        Self {
            decision: evaluate_runtime_gate(channel_env, data_dir_env),
        }
    }

    pub fn capture_from_env() -> Self {
        Self {
            decision: evaluate_runtime_gate_from_env(),
        }
    }

    pub fn evaluate(&self) -> Result<RuntimeGateConfig, GateRejection> {
        match &self.decision {
            Ok(cfg) => {
                if !cfg.data_dir.exists() {
                    return Err(GateRejection::DataDirNotFound(cfg.data_dir.clone()));
                }
                if !cfg.data_dir.is_dir() {
                    return Err(GateRejection::DataDirNotDirectory(cfg.data_dir.clone()));
                }
                Ok(cfg.clone())
            }
            Err(err) => Err(err.clone()),
        }
    }
}

static PRE_INIT_GATE_SNAPSHOT: OnceLock<PreInitGateSnapshot> = OnceLock::new();

/// Captures runtime gate eligibility before `scope_desktop_instance` can create
/// a previously nonexistent `BAT_TAURI_DATA_DIR`.
pub fn capture_pre_init_gate_snapshot() {
    let _ = PRE_INIT_GATE_SNAPSHOT.set(PreInitGateSnapshot::capture_from_env());
}

pub fn evaluate_runtime_gate_with_snapshot() -> Result<RuntimeGateConfig, GateRejection> {
    if let Some(snapshot) = PRE_INIT_GATE_SNAPSHOT.get() {
        snapshot.evaluate()
    } else {
        evaluate_runtime_gate_from_env()
    }
}

pub fn channel_info_path(data_dir: &Path) -> PathBuf {
    data_dir.join(CHANNEL_INFO_FILENAME)
}

fn ensure_not_symlink_dir(data_dir: &Path) -> io::Result<()> {
    let meta = fs::symlink_metadata(data_dir)?;
    if meta.file_type().is_symlink() || !meta.file_type().is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!(
                "dev-test-channel data_dir must be a real directory, not a symlink: {}",
                data_dir.display()
            ),
        ));
    }
    Ok(())
}

fn ensure_target_is_safe_to_replace(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.file_type().is_file() {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    format!(
                        "refusing to write {} through symlink or non-regular file",
                        path.display()
                    ),
                ));
            }
            Ok(())
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err),
    }
}

pub fn write_channel_info(data_dir: &Path, port: u16, token: &str) -> io::Result<PathBuf> {
    ensure_not_symlink_dir(data_dir)?;
    let path = channel_info_path(data_dir);
    ensure_target_is_safe_to_replace(&path)?;

    let payload = serde_json::json!({
        "port": port,
        "token": token,
    })
    .to_string();

    let tmp_path = data_dir.join(format!(
        "dev-test-channel.tmp.{}.{:016x}",
        std::process::id(),
        rand::random::<u64>()
    ));

    let write_res: io::Result<()> = (|| {
        #[cfg(unix)]
        let mut file = {
            use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
            let file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&tmp_path)?;
            file.set_permissions(fs::Permissions::from_mode(0o600))?;
            file
        };

        #[cfg(not(unix))]
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)?;

        file.write_all(payload.as_bytes())?;
        file.write_all(b"\n")?;
        file.flush()?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(err) = ensure_target_is_safe_to_replace(&path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(err) = fs::rename(&tmp_path, &path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn unique_temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "bat-dtc-gate-{label}-{}-{:016x}",
            std::process::id(),
            rand::random::<u64>()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn rejects_when_channel_env_is_missing() {
        let dir = unique_temp_dir("missing-channel");
        let res = evaluate_runtime_gate(None, dir.to_str());
        assert_eq!(res, Err(GateRejection::MissingChannelEnv));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_when_channel_env_is_not_one() {
        let dir = unique_temp_dir("invalid-channel");
        for bad in ["0", "true", "yes", "2", " "] {
            let res = evaluate_runtime_gate(Some(bad), dir.to_str());
            assert!(
                matches!(
                    res,
                    Err(GateRejection::InvalidChannelEnv(_)) | Err(GateRejection::MissingChannelEnv)
                ),
                "expected rejection for channel_env={bad:?}, got {res:?}"
            );
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_when_data_dir_env_is_missing_or_blank() {
        assert_eq!(
            evaluate_runtime_gate(Some("1"), None),
            Err(GateRejection::MissingDataDirEnv)
        );
        assert_eq!(
            evaluate_runtime_gate(Some("1"), Some("   ")),
            Err(GateRejection::MissingDataDirEnv)
        );
    }

    #[test]
    fn rejects_when_data_dir_does_not_exist() {
        let missing = std::env::temp_dir().join(format!(
            "bat-dtc-nonexistent-{}-{:016x}",
            std::process::id(),
            rand::random::<u64>()
        ));
        let _ = fs::remove_dir_all(&missing);
        let res = evaluate_runtime_gate(Some("1"), missing.to_str());
        assert_eq!(res, Err(GateRejection::DataDirNotFound(missing)));
    }

    #[test]
    fn rejects_when_data_dir_is_a_file_not_directory() {
        let dir = unique_temp_dir("file-not-dir");
        let file_path = dir.join("not-a-dir");
        fs::write(&file_path, b"hi").expect("write file");
        let res = evaluate_runtime_gate(Some("1"), file_path.to_str());
        assert_eq!(res, Err(GateRejection::DataDirNotDirectory(file_path)));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn accepts_when_channel_env_is_one_and_data_dir_exists() {
        let dir = unique_temp_dir("valid");
        let res = evaluate_runtime_gate(Some("1"), dir.to_str());
        assert_eq!(
            res,
            Ok(RuntimeGateConfig {
                data_dir: dir.clone()
            })
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn writes_channel_info_json_in_data_dir_with_0600_permissions() {
        let dir = unique_temp_dir("channel-info");
        let token = "a".repeat(64);
        let written_path = write_channel_info(&dir, 43210, &token).expect("write channel info");

        // Written directly in isolated data_dir, not under logs/
        assert_eq!(written_path, dir.join(CHANNEL_INFO_FILENAME));
        assert!(!dir.join("logs").join(CHANNEL_INFO_FILENAME).exists());

        let raw = fs::read_to_string(&written_path).expect("read channel info");
        let parsed: serde_json::Value = serde_json::from_str(&raw).expect("parse json");
        assert_eq!(parsed["port"], serde_json::json!(43210));
        assert_eq!(parsed["token"], serde_json::json!(token));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&written_path)
                .expect("metadata")
                .permissions()
                .mode();
            assert_eq!(
                mode & 0o777,
                0o600,
                "dev-test-channel.json must have 0600 permissions, got {:o}",
                mode & 0o777
            );
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn refuses_to_follow_symlink_for_channel_info_and_preserves_external_file() {
        use std::os::unix::fs::{symlink, PermissionsExt};

        let external_dir = unique_temp_dir("symlink-external");
        let sentinel_path = external_dir.join("sentinel.txt");
        fs::write(&sentinel_path, b"DO_NOT_TOUCH").expect("write sentinel");
        fs::set_permissions(&sentinel_path, fs::Permissions::from_mode(0o644))
            .expect("set sentinel permissions");

        let data_dir = unique_temp_dir("symlink-data-dir");
        let link_path = data_dir.join(CHANNEL_INFO_FILENAME);
        symlink(&sentinel_path, &link_path).expect("create symlink");

        let token = "b".repeat(64);
        let result = write_channel_info(&data_dir, 43210, &token);
        assert!(
            result.is_err(),
            "write_channel_info must reject symlinked dev-test-channel.json, got {result:?}"
        );

        let sentinel_content = fs::read_to_string(&sentinel_path).expect("read sentinel");
        assert_eq!(
            sentinel_content, "DO_NOT_TOUCH",
            "external sentinel file must remain untouched"
        );
        let sentinel_mode = fs::metadata(&sentinel_path)
            .expect("sentinel metadata")
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(
            sentinel_mode, 0o644,
            "external sentinel file permissions must not be modified, got {:o}",
            sentinel_mode
        );

        let _ = fs::remove_dir_all(&data_dir);
        let _ = fs::remove_dir_all(&external_dir);
    }

    #[test]
    fn pre_init_snapshot_still_rejects_after_directory_is_created_later() {
        let missing = std::env::temp_dir().join(format!(
            "bat-dtc-preinit-missing-{}-{:016x}",
            std::process::id(),
            rand::random::<u64>()
        ));
        let _ = fs::remove_dir_all(&missing);

        // Capture snapshot before scope_desktop_instance runs
        let snapshot = PreInitGateSnapshot::capture(Some("1"), missing.to_str());

        // Simulate scope_desktop_instance creating the previously nonexistent directory
        fs::create_dir_all(&missing).expect("create dir after snapshot");
        assert!(missing.is_dir());

        // Gate evaluation must still reject because directory did not exist pre-init
        let res = snapshot.evaluate();
        assert_eq!(res, Err(GateRejection::DataDirNotFound(missing.clone())));

        let _ = fs::remove_dir_all(&missing);
    }

    #[test]
    fn pre_init_snapshot_accepts_preexisting_directory() {
        let dir = unique_temp_dir("preinit-valid");
        let snapshot = PreInitGateSnapshot::capture(Some("1"), dir.to_str());
        assert_eq!(
            snapshot.evaluate(),
            Ok(RuntimeGateConfig {
                data_dir: dir.clone()
            })
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn refuses_symlink_data_dir_for_channel_info() {
        use std::os::unix::fs::symlink;

        let real_dir = unique_temp_dir("symlink-real-dir");
        let link_parent = unique_temp_dir("symlink-link-parent");
        let symlinked_data_dir = link_parent.join("linked-data-dir");
        symlink(&real_dir, &symlinked_data_dir).expect("create dir symlink");

        let token = "c".repeat(64);
        let result = write_channel_info(&symlinked_data_dir, 43210, &token);
        assert!(
            result.is_err(),
            "write_channel_info must reject symlinked data_dir, got {result:?}"
        );
        assert!(
            !real_dir.join(CHANNEL_INFO_FILENAME).exists(),
            "must not write channel info through symlinked data_dir"
        );

        let _ = fs::remove_dir_all(&link_parent);
        let _ = fs::remove_dir_all(&real_dir);
    }
}
