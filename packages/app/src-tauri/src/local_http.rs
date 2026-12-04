use serde::Serialize;
use std::{collections::HashMap, sync::Mutex};
use tokio::sync::oneshot;

#[derive(Default)]
pub struct LocalRequests(Mutex<HashMap<String, oneshot::Sender<()>>>);

#[tauri::command]
pub fn cancel_local_http(request_id: String, state: tauri::State<LocalRequests>) {
    if let Some(cancel) = state.0.lock().unwrap().remove(&request_id) {
        let _ = cancel.send(());
    }
}
use tauri::ipc::Channel;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "event", content = "data")]
pub enum LocalHttpStreamEvent {
    #[serde(rename_all = "camelCase")]
    Start {
        status: u16,
        status_text: String,
        headers: Vec<(String, String)>,
    },
    Chunk(Vec<u8>),
    End,
    Error(String),
}

fn rewrite_localhost_ipv4(raw_url: &str) -> String {
    if let Some(rest) = raw_url.strip_prefix("http://localhost") {
        if rest.is_empty() || rest.starts_with(':') || rest.starts_with('/') {
            return format!("http://127.0.0.1{rest}");
        }
    }
    if let Some(rest) = raw_url.strip_prefix("https://localhost") {
        if rest.is_empty() || rest.starts_with(':') || rest.starts_with('/') {
            return format!("https://127.0.0.1{rest}");
        }
    }
    raw_url.to_string()
}

/// Execute an HTTP request to a local AI server (e.g. Ollama / LM Studio) directly from Rust
/// without system proxy interference or WebView `Origin` headers (which trigger 403 on Ollama).
#[tauri::command]
pub async fn local_http_fetch(
    request_id: String,
    state: tauri::State<'_, LocalRequests>,
    url: String,
    method: String,
    headers: Vec<(String, String)>,
    body: Option<Vec<u8>>,
    body_text: Option<String>,
    on_event: Channel<LocalHttpStreamEvent>,
) -> Result<(), String> {
    let body = body_text.map(String::into_bytes).or(body);
    let (cancel, cancelled) = oneshot::channel();
    state.0.lock().unwrap().insert(request_id.clone(), cancel);
    let result = tokio::select! {
        result = stream_request(url, method, headers, body, on_event) => result,
        _ = cancelled => Ok(()),
    };
    state.0.lock().unwrap().remove(&request_id);
    result
}

async fn stream_request(
    url: String,
    method: String,
    headers: Vec<(String, String)>,
    body: Option<Vec<u8>>,
    on_event: Channel<LocalHttpStreamEvent>,
) -> Result<(), String> {
    let target_url = rewrite_localhost_ipv4(&url);

    let client = reqwest::Client::builder()
        .no_proxy()
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))?;

    let parsed_method = reqwest::Method::from_bytes(method.as_bytes())
        .map_err(|e| format!("Invalid HTTP method: {e}"))?;

    let mut req = client.request(parsed_method, &target_url);

    for (name, value) in headers {
        let lower = name.to_ascii_lowercase();
        // Strip browser-injected origin/referer/host headers so Ollama never rejects with 403
        if matches!(
            lower.as_str(),
            "origin" | "referer" | "host" | "content-length" | "user-agent"
        ) {
            continue;
        }
        req = req.header(&name, &value);
    }

    if let Some(bytes) = body {
        if !bytes.is_empty() {
            req = req.body(bytes);
        }
    }

    let mut response = req
        .send()
        .await
        .map_err(|e| format!("Local HTTP request failed ({target_url}): {e}"))?;

    let status = response.status();
    let status_text = status.canonical_reason().unwrap_or("").to_string();
    let resp_headers: Vec<(String, String)> = response
        .headers()
        .iter()
        .filter_map(|(k, v)| {
            v.to_str()
                .ok()
                .map(|val| (k.as_str().to_string(), val.to_string()))
        })
        .collect();

    let _ = on_event.send(LocalHttpStreamEvent::Start {
        status: status.as_u16(),
        status_text,
        headers: resp_headers,
    });

    loop {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                if !chunk.is_empty() {
                    if on_event
                        .send(LocalHttpStreamEvent::Chunk(chunk.to_vec()))
                        .is_err()
                    {
                        break;
                    }
                }
            }
            Ok(None) => {
                let _ = on_event.send(LocalHttpStreamEvent::End);
                break;
            }
            Err(err) => {
                let _ = on_event.send(LocalHttpStreamEvent::Error(err.to_string()));
                break;
            }
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[test]
    fn rewrites_localhost_to_ipv4() {
        assert_eq!(
            rewrite_localhost_ipv4("http://localhost:11434/v1/chat/completions"),
            "http://127.0.0.1:11434/v1/chat/completions"
        );
        assert_eq!(
            rewrite_localhost_ipv4("http://127.0.0.1:11434/api/tags"),
            "http://127.0.0.1:11434/api/tags"
        );
    }

    #[tokio::test]
    async fn strips_origin_and_streams_without_403() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 4096];
            let n = socket.read(&mut buf).await.unwrap();
            let req_text = String::from_utf8_lossy(&buf[..n]).to_lowercase();
            assert!(
                !req_text.contains("\norigin:"),
                "Origin header must be stripped: {req_text}"
            );
            let body = "data: {\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}\n\ndata: [DONE]\n\n";
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            socket.write_all(resp.as_bytes()).await.unwrap();
        });

        let url = rewrite_localhost_ipv4(&format!(
            "http://localhost:{}/v1/chat/completions",
            addr.port()
        ));
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let resp = client.post(url).body("{}").send().await.unwrap();
        assert_eq!(resp.status().as_u16(), 200);
        let text = resp.text().await.unwrap();
        assert!(text.contains("\"ok\""));
        server.await.unwrap();
    }
}
