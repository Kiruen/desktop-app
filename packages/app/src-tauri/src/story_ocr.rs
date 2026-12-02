use serde::Serialize;

#[derive(Serialize)]
pub struct Line {
    text: String,
    x: f32,
    y: f32,
}

#[cfg(target_os = "windows")]
fn recognize(bytes: &[u8]) -> windows::core::Result<Vec<Line>> {
    use windows::{
        Graphics::Imaging::BitmapDecoder,
        Media::Ocr::OcrEngine,
        Storage::Streams::{DataWriter, InMemoryRandomAccessStream},
    };
    let stream = InMemoryRandomAccessStream::new()?;
    let writer = DataWriter::CreateDataWriter(&stream.GetOutputStreamAt(0)?)?;
    writer.WriteBytes(bytes)?;
    writer.StoreAsync()?.get()?;
    writer.DetachStream()?;
    stream.Seek(0)?;
    let decoder = BitmapDecoder::CreateAsync(&stream)?.get()?;
    let bitmap = decoder.GetSoftwareBitmapAsync()?.get()?;
    let width = bitmap.PixelWidth()? as f32;
    let height = bitmap.PixelHeight()? as f32;
    let engine = OcrEngine::TryCreateFromUserProfileLanguages()?;
    let result = engine.RecognizeAsync(&bitmap)?.get()?;
    let mut lines = Vec::new();
    for line in result.Lines()? {
        let words = line.Words()?;
        if words.Size()? == 0 {
            continue;
        }
        let rect = words.GetAt(0)?.BoundingRect()?;
        lines.push(Line {
            text: line.Text()?.to_string(),
            x: (rect.X + rect.Width / 2.0) / width,
            y: (rect.Y + rect.Height / 2.0) / height,
        });
    }
    Ok(lines)
}

#[tauri::command]
pub async fn recognize_story_lines(jpeg: String) -> Result<Vec<Line>, String> {
    #[cfg(target_os = "windows")]
    {
        use base64::{engine::general_purpose::STANDARD, Engine};
        if jpeg.len() > 4_000_000 {
            return Err("Page image exceeds OCR limit".into());
        }
        let bytes = STANDARD.decode(jpeg).map_err(|e| e.to_string())?;
        tauri::async_runtime::spawn_blocking(move || recognize(&bytes).map_err(|e| e.to_string()))
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = jpeg;
        Ok(Vec::new())
    }
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    #[test]
    fn recognize_local_scan_when_supplied() {
        let Ok(path) = std::env::var("STORY_OCR_JPEG") else {
            return;
        };
        let lines = super::recognize(&std::fs::read(path).unwrap()).unwrap();
        assert!(lines.len() > 10);
        if let Ok(path) = std::env::var("STORY_OCR_RESULT") {
            std::fs::write(path, serde_json::to_vec(&lines).unwrap()).unwrap();
        }
    }
}
