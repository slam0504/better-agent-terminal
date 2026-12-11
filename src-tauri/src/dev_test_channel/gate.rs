use std::fmt;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};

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

pub fn channel_info_path(data_dir: &Path) -> PathBuf {
    data_dir.join(CHANNEL_INFO_FILENAME)
}

pub fn write_channel_info(data_dir: &Path, port: u16, token: &str) -> std::io::Result<PathBuf> {
    let path = channel_info_path(data_dir);
    let payload = serde_json::json!({
        "port": port,
        "token": token,
    })
    .to_string();

    #[cfg(unix)]
    let mut file = {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let file = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(&path)?;
        file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
        file
    };

    #[cfg(not(unix))]
    let mut file = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(&path)?;

    file.write_all(payload.as_bytes())?;
    file.write_all(b"\n")?;
    file.flush()?;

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
}
