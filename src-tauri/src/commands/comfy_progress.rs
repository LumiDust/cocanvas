//! Loopback-only event stream for the local ComfyUI server. The desktop
//! WebView's origin differs from the server even on the same machine.
use futures_util::StreamExt;
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
    time::Duration,
};
use tauri::ipc::Channel;
use tokio::{sync::oneshot, time::timeout};
use tokio_tungstenite::{connect_async, tungstenite::Message};
use uuid::Uuid;

static STREAMS: LazyLock<Mutex<HashMap<String, oneshot::Sender<()>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn endpoint(source: &str) -> Result<String, &'static str> {
    let url = reqwest::Url::parse(source).map_err(|_| "Invalid progress URL")?;
    let pairs: Vec<_> = url.query_pairs().collect();
    if url.scheme() != "ws"
        || !matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || url.path() != "/ws"
        || pairs.len() != 1
        || pairs[0].0 != "clientId"
        || !pairs[0].1.starts_with("custom-local-comfy-v2-")
        || !pairs[0]
            .1
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-')
    {
        return Err("Unsupported local progress endpoint");
    }
    Ok(url.to_string())
}

#[tauri::command]
pub async fn open_comfy_progress(
    source: String,
    events: Channel<Option<String>>,
) -> Result<String, String> {
    let address = endpoint(&source)?;
    let (mut stream, _) = timeout(Duration::from_millis(1500), connect_async(address))
        .await
        .map_err(|_| "Progress connection timed out")?
        .map_err(|_| "Progress stream unavailable")?;
    let id = Uuid::new_v4().to_string();
    let (cancel, mut closed) = oneshot::channel();
    STREAMS.lock().unwrap().insert(id.clone(), cancel);
    let key = id.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::select! {
                _ = &mut closed => break,
                packet = timeout(Duration::from_secs(3600), stream.next()) => match packet {
                    Ok(Some(Ok(Message::Text(text)))) => {
                        if text.len() <= 1_048_576 && events.send(Some(text.to_string())).is_err() {
                            break;
                        }
                    }
                    Ok(Some(Ok(Message::Close(_)))) => break,
                    Ok(Some(Ok(_))) => continue,
                    _ => break,
                }
            }
        }
        STREAMS.lock().unwrap().remove(&key);
        let _ = events.send(None);
    });
    Ok(id)
}

#[tauri::command]
pub fn close_comfy_progress(id: String) {
    if let Some(cancel) = STREAMS.lock().unwrap().remove(&id) {
        let _ = cancel.send(());
    }
}

#[cfg(test)]
mod tests {
    use super::endpoint;
    #[tokio::test]
    #[ignore = "requires a running local ComfyUI server on port 8188"]
    async fn local_server_streams_status_without_submission() {
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let events = tauri::ipc::Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(value) = body {
                if let Ok(text) = serde_json::from_str::<String>(&value) {
                    let _ = tx.send(text);
                }
            }
            Ok(())
        });
        let address = format!(
            "ws://127.0.0.1:8188/ws?clientId=custom-local-comfy-v2-{}",
            uuid::Uuid::new_v4()
        );
        let id = super::open_comfy_progress(address, events).await.unwrap();
        let event = super::timeout(super::Duration::from_secs(3), rx.recv()).await;
        super::close_comfy_progress(id);
        let data: serde_json::Value = serde_json::from_str(&event.unwrap().unwrap()).unwrap();
        assert_eq!(data["type"], "status");
    }

    #[test]
    fn restrict_progress_to_local_comfy_clients() {
        let valid = "ws://127.0.0.1:8188/ws?clientId=custom-local-comfy-v2-test";
        assert!(endpoint(valid).is_ok());
        assert!(endpoint(&valid.replace("127.0.0.1", "example.org")).is_err());
        assert!(endpoint(&valid.replace("/ws?", "/other?")).is_err());
        assert!(endpoint(&format!("{valid}&key=x")).is_err());
    }
}
