use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};
use tauri::AppHandle;

fn project(root: &Path, book: &str) -> Result<PathBuf, String> {
    if book.is_empty()
        || book.len() > 100
        || !book
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("Invalid book ID".into());
    }
    let dir = root.join("reading-projects").join(format!("book-{book}"));
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn save(dir: &Path, page: u32, kind: &str, content: &str) -> Result<PathBuf, String> {
    let ext = match kind {
        "code" => "txt",
        "excerpt" | "note" | "quiz" | "outline" | "glossary" | "explain" | "trace" => "md",
        "output" => "log",
        _ => return Err("Unknown artifact type".into()),
    };
    if page == 0 || content.trim().is_empty() || content.len() > 65536 {
        return Err("Empty or oversized page artifact".into());
    }
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    content.hash(&mut h);
    let file = dir.join(format!("p{page:05}-{kind}-{:016x}.{ext}", h.finish()));
    // Publish only a complete file, including when two page visits overlap.
    let temp = dir.join(uuid::Uuid::new_v4().to_string());
    fs::write(&temp, content).map_err(|e| e.to_string())?;
    let result = fs::hard_link(&temp, &file);
    let _ = fs::remove_file(temp);
    match result {
        Ok(()) => Ok(file),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(file),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
pub async fn reading_artifact(
    app: AppHandle,
    book: String,
    page: u32,
    kind: String,
    content: String,
) -> Result<String, String> {
    let dir = project(&crate::storage::resolve_data_root(&app)?, &book)?;
    let value = match kind.as_str() {
        "folder" => {
            #[cfg(target_os = "windows")]
            Command::new(
                std::env::var_os("SystemRoot")
                    .map(PathBuf::from)
                    .unwrap_or_else(|| PathBuf::from("C:\\Windows"))
                    .join("explorer.exe"),
            )
            .arg(&dir)
            .spawn()
            .map_err(|e| e.to_string())?;
            dir
        }
        "list" => {
            let mut entries = fs::read_dir(dir)
                .map_err(|e| e.to_string())?
                .flatten()
                .filter_map(|e| e.file_name().into_string().ok())
                .filter(|n| n.starts_with('p'))
                .collect::<Vec<_>>();
            entries.sort();
            return Ok(entries.join("\n"));
        }
        "editor" => {
            let path = save(&dir, page, "code", &content)?;
            #[cfg(target_os = "windows")]
            Command::new(
                std::env::var_os("SystemRoot")
                    .map(PathBuf::from)
                    .unwrap_or_else(|| PathBuf::from("C:\\Windows"))
                    .join("System32")
                    .join("notepad.exe"),
            )
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
            path
        }
        k => save(&dir, page, k, &content)?,
    };
    Ok(value.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn reading_codex(
    app: AppHandle,
    book: String,
    prompt: String,
    images: Option<Vec<String>>,
) -> Result<String, String> {
    if prompt.len() > 24000 {
        return Err("Page exceeds Codex input limit".into());
    }
    let dir = project(&crate::storage::resolve_data_root(&app)?, &book)?;
    tauri::async_runtime::spawn_blocking(move || {
        run_codex(&dir, &prompt, images.unwrap_or_default())
    })
    .await
    .map_err(|e| e.to_string())?
}

struct PageImages(Vec<PathBuf>);
impl Drop for PageImages {
    fn drop(&mut self) {
        for path in &self.0 {
            let _ = fs::remove_file(path);
        }
    }
}

fn run_codex(dir: &Path, prompt: &str, images: Vec<String>) -> Result<String, String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    if images.len() > 24 || images.iter().map(String::len).sum::<usize>() > 32 * 1024 * 1024 {
        return Err("Page images exceed the request limit".into());
    }
    let mut files = PageImages(Vec::new());
    for image in images {
        let (prefix, data) = image.split_once(',').ok_or("Invalid page image")?;
        let extension = match prefix {
            "data:image/jpeg;base64" => "jpg",
            "data:image/png;base64" => "png",
            "data:image/webp;base64" => "webp",
            _ => return Err("Invalid page image format".into()),
        };
        let bytes = STANDARD.decode(data).map_err(|e| e.to_string())?;
        let path = dir.join(format!("{}.{}", uuid::Uuid::new_v4(), extension));
        files.0.push(path.clone());
        fs::write(path, bytes).map_err(|e| e.to_string())?;
    }
    let result = dir.join(format!("{}.reply", uuid::Uuid::new_v4()));
    let mut cmd = Command::new("codex");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.current_dir(dir)
        .args([
            "exec",
            "--ephemeral",
            "--skip-git-repo-check",
            "--sandbox",
            "read-only",
            "--disable",
            "shell_tool",
            "-m",
            "gpt-6-luna",
            "-c",
            "model_reasoning_effort=\"max\"",
            "-o",
        ])
        .arg(&result);
    for path in &files.0 {
        cmd.arg("--image").arg(path);
    }
    let mut child = cmd
        .arg("-")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Codex CLI: {e}"))?;
    let answer = (|| {
        child
            .stdin
            .take()
            .ok_or("Codex stdin unavailable")?
            .write_all(prompt.as_bytes())
            .map_err(|e| e.to_string())?;
        let deadline = Instant::now() + Duration::from_secs(100);
        loop {
            if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
                if !status.success() {
                    return Err(format!(
                        "Codex exited {status}. Check CLI login and gpt-6-luna access."
                    ));
                }
                return fs::read_to_string(&result).map_err(|e| e.to_string());
            }
            if Instant::now() > deadline {
                return Err("Codex timed out".into());
            }
            std::thread::sleep(Duration::from_millis(120));
        }
    })();
    if answer.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    let _ = fs::remove_file(result);
    answer
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn project_artifacts_are_separate_and_repeatable() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        assert!(project(&root, "../outside").is_err());
        let dir = project(&root, "abc").unwrap();
        let p = save(&dir, 2, "code", "1+2").unwrap();
        assert_eq!(p, save(&dir, 2, "code", "1+2").unwrap());
        assert_ne!(p, save(&dir, 3, "code", "1+2").unwrap());
        assert!(save(&dir, 2, "../x", "x").is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
