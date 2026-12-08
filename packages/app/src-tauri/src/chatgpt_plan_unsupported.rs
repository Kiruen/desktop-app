use tauri::State;

#[derive(Default)]
pub struct ChatGptAuthState;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionStatus {
    connected: bool,
    email: Option<String>,
}

#[tauri::command]
pub async fn chatgpt_sign_in() -> Result<ConnectionStatus, String> {
    Err("ChatGPT 计划额度连接仅支持桌面版".into())
}

#[tauri::command]
pub fn chatgpt_connection_status() -> Result<ConnectionStatus, String> {
    Ok(ConnectionStatus {
        connected: false,
        email: None,
    })
}

#[tauri::command]
pub fn chatgpt_disconnect() -> Result<(), String> {
    Ok(())
}

#[tauri::command]
pub async fn chatgpt_get_access_token(
    _state: State<'_, ChatGptAuthState>,
) -> Result<String, String> {
    Err("ChatGPT 计划额度连接仅支持桌面版".into())
}

#[tauri::command]
pub async fn chatgpt_list_models(
    _state: State<'_, ChatGptAuthState>,
) -> Result<Vec<String>, String> {
    Err("ChatGPT 计划额度连接仅支持桌面版".into())
}
