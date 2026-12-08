use std::{
    collections::HashMap,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use jsonwebtoken::{decode, decode_header, jwk::JwkSet, Algorithm, DecodingKey, Validation};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::Mutex,
    time::timeout,
};
use url::{form_urlencoded, Url};
use uuid::Uuid;

const ISSUER: &str = "https://auth.openai.com";
const AUTHORIZE_URL: &str = "https://auth.openai.com/api/accounts/authorize";
const TOKEN_URL: &str = "https://auth.openai.com/api/accounts/oauth/token";
const JWKS_URL: &str = "https://auth.openai.com/.well-known/jwks.json";
const RESOURCE: &str = "https://api.openai.com/v1";
const SERVICE: &str = "com.kiruen.reader.chatgpt";
const CREDENTIAL_USER: &str = "default";
const HOST_ID_USER: &str = "host-id";
const CREDENTIAL_BUNDLE_PREFIX: &str = "reader-chatgpt-v1:";
// Windows Credential Manager limits one credential blob to 2560 bytes.
// Base64 chunks leave enough headroom for UTF-16 handling by keyring backends.
const CREDENTIAL_CHUNK_BYTES: usize = 1200;
const REQUIRED_SCOPE: &str = "chatgpt.tokens.use.direct";

#[derive(Default)]
pub struct ChatGptAuthState {
    sign_in_lock: Mutex<()>,
    refresh_lock: Mutex<()>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionStatus {
    connected: bool,
    email: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
struct ChatGptCredentials {
    subject: String,
    email: Option<String>,
    client_id: String,
    host_id: String,
    id_token: String,
    access_token: String,
    refresh_token: String,
    scopes: Vec<String>,
    expires_at: u64,
}

#[derive(Deserialize)]
struct OAuthTokens {
    access_token: String,
    refresh_token: Option<String>,
    id_token: Option<String>,
    expires_in: u64,
    scope: Option<String>,
}

#[derive(Deserialize)]
struct IdTokenClaims {
    iss: String,
    sub: String,
    nonce: Option<String>,
    email: Option<String>,
}

#[derive(Deserialize)]
struct ModelCatalog {
    models: Vec<CatalogModel>,
}

#[derive(Deserialize)]
struct CatalogModel {
    slug: String,
    visibility: Option<String>,
}

struct Callback {
    code: String,
    state: String,
    client_id: Option<String>,
    error: Option<String>,
}

fn credential_entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, CREDENTIAL_USER).map_err(|_| "系统凭据库不可用".to_string())
}

fn credential_chunk_entry(generation: &str, index: usize) -> Result<keyring::Entry, String> {
    let user = format!("bundle-{generation}-{index}");
    keyring::Entry::new(SERVICE, &user).map_err(|_| "系统凭据库不可用".to_string())
}

fn parse_credential_manifest(value: &str) -> Option<(&str, usize)> {
    let value = value.strip_prefix(CREDENTIAL_BUNDLE_PREFIX)?;
    let (generation, chunk_count) = value.split_once(':')?;
    if generation.len() != 32
        || !generation
            .chars()
            .all(|character| character.is_ascii_hexdigit())
    {
        return None;
    }
    let chunk_count = chunk_count.parse::<usize>().ok()?;
    if chunk_count == 0 || chunk_count > 64 {
        return None;
    }
    Some((generation, chunk_count))
}

fn delete_credential_chunks(generation: &str, chunk_count: usize) -> Result<(), String> {
    for index in 0..chunk_count {
        let entry = credential_chunk_entry(generation, index)?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => {}
            Err(_) => return Err("无法从系统凭据库清理 ChatGPT 登录凭据".into()),
        }
    }
    Ok(())
}

fn encode_credential_bundle(serialized: &[u8], generation: &str) -> (String, Vec<String>) {
    let encoded = URL_SAFE_NO_PAD.encode(serialized);
    let chunks = encoded
        .as_bytes()
        .chunks(CREDENTIAL_CHUNK_BYTES)
        .map(|chunk| String::from_utf8(chunk.to_vec()).expect("base64 is valid UTF-8"))
        .collect::<Vec<_>>();
    let manifest = format!("{CREDENTIAL_BUNDLE_PREFIX}{generation}:{}", chunks.len());
    (manifest, chunks)
}

fn host_id() -> Result<String, String> {
    let entry =
        keyring::Entry::new(SERVICE, HOST_ID_USER).map_err(|_| "系统凭据库不可用".to_string())?;
    match entry.get_password() {
        Ok(value) if value.starts_with("urn:uuid:") => Ok(value),
        Ok(_) => Err("Reader 的 ChatGPT 主机标识无效".into()),
        Err(keyring::Error::NoEntry) => {
            let value = format!("urn:uuid:{}", Uuid::new_v4());
            entry
                .set_password(&value)
                .map_err(|_| "无法保存 ChatGPT 主机标识到系统凭据库".to_string())?;
            Ok(value)
        }
        Err(_) => Err("无法读取 ChatGPT 主机标识".into()),
    }
}

fn load_credentials() -> Result<Option<ChatGptCredentials>, String> {
    match credential_entry()?.get_password() {
        Ok(value) => {
            let serialized =
                if let Some((generation, chunk_count)) = parse_credential_manifest(&value) {
                    let mut encoded = String::new();
                    for index in 0..chunk_count {
                        let chunk = credential_chunk_entry(generation, index)?
                            .get_password()
                            .map_err(|_| "已保存的 ChatGPT 凭据不完整，请重新连接".to_string())?;
                        encoded.push_str(&chunk);
                    }
                    let payload = URL_SAFE_NO_PAD
                        .decode(encoded.as_bytes())
                        .map_err(|_| "已保存的 ChatGPT 凭据无法解码，请重新连接".to_string())?;
                    String::from_utf8(payload)
                        .map_err(|_| "已保存的 ChatGPT 凭据格式无效，请重新连接".to_string())?
                } else if value.starts_with(CREDENTIAL_BUNDLE_PREFIX) {
                    return Err("已保存的 ChatGPT 凭据索引无效，请重新连接".into());
                } else {
                    // Read credentials written by the original single-entry format.
                    value
                };
            serde_json::from_str(&serialized)
                .map(Some)
                .map_err(|_| "已保存的 ChatGPT 凭据无法读取，请重新连接".to_string())
        }
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("无法读取系统凭据库中的 ChatGPT 登录".into()),
    }
}

fn save_credentials(credentials: &ChatGptCredentials) -> Result<(), String> {
    let serialized =
        serde_json::to_vec(credentials).map_err(|_| "无法序列化 ChatGPT 凭据".to_string())?;
    let previous = credential_entry()?.get_password().ok();
    let generation = Uuid::new_v4().simple().to_string();
    let (manifest, chunks) = encode_credential_bundle(&serialized, &generation);
    for (index, chunk) in chunks.iter().enumerate() {
        let entry = credential_chunk_entry(&generation, index)?;
        if entry.set_password(chunk).is_err() {
            let _ = delete_credential_chunks(&generation, index);
            return Err("无法将 ChatGPT 登录凭据分块保存到系统凭据库".into());
        }
    }
    if credential_entry()?.set_password(&manifest).is_err() {
        let _ = delete_credential_chunks(&generation, chunks.len());
        return Err("无法将 ChatGPT 登录索引保存到系统凭据库".into());
    }
    if let Some(previous) = previous.as_deref() {
        if let Some((old_generation, old_chunk_count)) = parse_credential_manifest(previous) {
            if old_generation != generation {
                let _ = delete_credential_chunks(old_generation, old_chunk_count);
            }
        }
    }
    Ok(())
}

fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn scopes_from(value: &str) -> Vec<String> {
    value.split_whitespace().map(str::to_owned).collect()
}

async fn verify_id_token(
    client: &Client,
    token: &str,
    client_id: &str,
    expected_nonce: Option<&str>,
) -> Result<IdTokenClaims, String> {
    let header = decode_header(token).map_err(|_| "ChatGPT 返回的身份令牌无效".to_string())?;
    if header.alg != Algorithm::RS256 {
        return Err("ChatGPT 身份令牌使用了不支持的签名算法".into());
    }
    let kid = header
        .kid
        .as_deref()
        .ok_or("ChatGPT 身份令牌缺少签名标识")?;
    let jwks = client
        .get(JWKS_URL)
        .send()
        .await
        .map_err(|_| "无法获取 ChatGPT 身份验证密钥".to_string())?
        .error_for_status()
        .map_err(|_| "无法获取 ChatGPT 身份验证密钥".to_string())?
        .json::<JwkSet>()
        .await
        .map_err(|_| "ChatGPT 身份验证密钥格式无效".to_string())?;
    let jwk = jwks.find(kid).ok_or("ChatGPT 身份令牌签名密钥未受信任")?;
    let decoding_key =
        DecodingKey::from_jwk(jwk).map_err(|_| "ChatGPT 身份令牌签名密钥无效".to_string())?;
    let mut validation = Validation::new(Algorithm::RS256);
    validation.set_issuer(&[ISSUER]);
    validation.set_audience(&[client_id]);
    validation.set_required_spec_claims(&["exp", "iss", "aud", "sub"]);
    let claims = decode::<IdTokenClaims>(token, &decoding_key, &validation)
        .map_err(|_| "ChatGPT 身份令牌校验失败".to_string())?
        .claims;
    if claims.iss != ISSUER || claims.sub.trim().is_empty() {
        return Err("ChatGPT 身份令牌的签发方或用户标识无效".into());
    }
    if let Some(nonce) = expected_nonce {
        if claims.nonce.as_deref() != Some(nonce) {
            return Err("ChatGPT 登录 nonce 校验失败".into());
        }
    }
    Ok(claims)
}

fn make_authorization_url(
    client_id: &str,
    host_id: &str,
    redirect_uri: &str,
    state: &str,
    nonce: &str,
    challenge: &str,
    existing: Option<&ChatGptCredentials>,
) -> Result<String, String> {
    let mut url = Url::parse(AUTHORIZE_URL).map_err(|_| "ChatGPT 登录地址无效".to_string())?;
    {
        let mut query = url.query_pairs_mut();
        query
            .append_pair("client_id", client_id)
            .append_pair("ext_agent_host_id", host_id)
            .append_pair("response_type", "code")
            .append_pair("redirect_uri", redirect_uri)
            .append_pair(
                "scope",
                "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
            )
            .append_pair("resource", RESOURCE)
            .append_pair("state", state)
            .append_pair("nonce", nonce)
            .append_pair("code_challenge_method", "S256")
            .append_pair("code_challenge", challenge);
        if client_id == "dynamic_agent_client" {
            query.append_pair("agent_name_hint", "Reader");
        }
        if let Some(credentials) = existing {
            query.append_pair("id_token_hint", &credentials.id_token);
            if let Some(email) = credentials.email.as_deref() {
                query.append_pair("login_hint", email);
            }
        }
    }
    Ok(url.into())
}

async fn receive_callback(listener: TcpListener) -> Result<Callback, String> {
    let (mut stream, _) = timeout(Duration::from_secs(300), listener.accept())
        .await
        .map_err(|_| "ChatGPT 登录等待超时".to_string())?
        .map_err(|_| "无法接收 ChatGPT 登录回调".to_string())?;
    let mut bytes = vec![0u8; 8192];
    let read = timeout(Duration::from_secs(10), stream.read(&mut bytes))
        .await
        .map_err(|_| "读取 ChatGPT 登录回调超时".to_string())?
        .map_err(|_| "读取 ChatGPT 登录回调失败".to_string())?;
    bytes.truncate(read);
    let request =
        std::str::from_utf8(&bytes).map_err(|_| "ChatGPT 登录回调格式无效".to_string())?;
    let target = request
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .ok_or("ChatGPT 登录回调请求无效")?;
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    if path != "/auth/callback" {
        write_callback_page(&mut stream, 404, "登录回调地址无效，请返回 Reader 重试。\n").await;
        return Err("ChatGPT 登录回调路径不匹配".into());
    }
    let mut params = HashMap::new();
    for (key, value) in form_urlencoded::parse(query.as_bytes()) {
        if params
            .insert(key.into_owned(), value.into_owned())
            .is_some()
        {
            write_callback_page(&mut stream, 400, "登录回调参数重复，请返回 Reader 重试。\n").await;
            return Err("ChatGPT 登录回调包含重复参数".into());
        }
    }
    let callback = Callback {
        code: params.remove("code").unwrap_or_default(),
        state: params.remove("state").unwrap_or_default(),
        client_id: params.remove("client_id"),
        error: params.remove("error"),
    };
    if callback.state.is_empty() {
        write_callback_page(&mut stream, 400, "登录状态校验失败，请返回 Reader 重试。\n").await;
        return Err("ChatGPT 登录回调缺少 state".into());
    }
    write_callback_page(
        &mut stream,
        200,
        "ChatGPT 授权已返回 Reader。可以关闭此页面。\n",
    )
    .await;
    Ok(callback)
}

async fn write_callback_page(stream: &mut TcpStream, status: u16, message: &str) {
    let status_text = if status == 200 {
        "OK"
    } else if status == 404 {
        "Not Found"
    } else {
        "Bad Request"
    };
    let body = format!(
        "<!doctype html><meta charset=\"utf-8\"><title>Reader</title><p>{}</p>",
        message
    );
    let response = format!(
        "HTTP/1.1 {status} {status_text}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.shutdown().await;
}

async fn exchange_code(
    client: &Client,
    client_id: &str,
    code: &str,
    verifier: &str,
    redirect_uri: &str,
) -> Result<OAuthTokens, String> {
    let response = client
        .post(TOKEN_URL)
        .form(&[
            ("grant_type", "authorization_code"),
            ("client_id", client_id),
            ("code", code),
            ("code_verifier", verifier),
            ("redirect_uri", redirect_uri),
            ("resource", RESOURCE),
        ])
        .send()
        .await
        .map_err(|_| "无法连接 ChatGPT 登录服务".to_string())?;
    if !response.status().is_success() {
        return Err(format!(
            "ChatGPT 授权码兑换失败（HTTP {}），请重新连接",
            response.status()
        ));
    }
    response
        .json::<OAuthTokens>()
        .await
        .map_err(|_| "ChatGPT 登录服务返回了无效令牌".to_string())
}

fn credentials_from_tokens(
    previous: Option<&ChatGptCredentials>,
    client_id: String,
    host_id: String,
    subject: String,
    email: Option<String>,
    id_token: String,
    tokens: OAuthTokens,
    scopes: Vec<String>,
) -> Result<ChatGptCredentials, String> {
    if !scopes.iter().any(|scope| scope == REQUIRED_SCOPE) {
        return Err("此 ChatGPT 账号未授予计划额度调用权限，请在浏览器中重新授权".into());
    }
    let refresh_token = tokens
        .refresh_token
        .or_else(|| previous.map(|value| value.refresh_token.clone()))
        .ok_or("ChatGPT 登录没有返回可续期凭据，请重试")?;
    Ok(ChatGptCredentials {
        subject,
        email,
        client_id,
        host_id,
        id_token,
        access_token: tokens.access_token,
        refresh_token,
        scopes,
        expires_at: now_unix().saturating_add(tokens.expires_in),
    })
}

#[tauri::command]
pub async fn chatgpt_sign_in(
    app: AppHandle,
    state: State<'_, ChatGptAuthState>,
) -> Result<ConnectionStatus, String> {
    let _sign_in = state.sign_in_lock.lock().await;
    let previous = load_credentials()?;
    let registered_client_id = previous
        .as_ref()
        .map(|credentials| credentials.client_id.as_str())
        .unwrap_or("dynamic_agent_client");
    let host_id = match previous.as_ref() {
        Some(credentials) => credentials.host_id.clone(),
        None => host_id()?,
    };
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|_| "无法启动本机 ChatGPT 登录回调".to_string())?;
    let port = listener
        .local_addr()
        .map_err(|_| "无法读取 ChatGPT 登录回调端口".to_string())?
        .port();
    let redirect_uri = format!("http://127.0.0.1:{port}/auth/callback");
    let state_value = Uuid::new_v4().simple().to_string();
    let nonce = Uuid::new_v4().simple().to_string();
    let verifier = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let authorization_url = make_authorization_url(
        registered_client_id,
        &host_id,
        &redirect_uri,
        &state_value,
        &nonce,
        &challenge,
        previous.as_ref(),
    )?;
    app.opener()
        .open_url(authorization_url, None::<&str>)
        .map_err(|_| "无法打开系统浏览器进行 ChatGPT 登录".to_string())?;

    let callback = receive_callback(listener).await?;
    if callback.state != state_value {
        return Err("ChatGPT 登录 state 校验失败".into());
    }
    if callback.error.is_some() {
        return Err("ChatGPT 登录已取消或未获授权".into());
    }
    if callback.code.is_empty() {
        return Err("ChatGPT 登录回调没有授权码".into());
    }
    let issued_client_id = if let Some(previous) = previous.as_ref() {
        if callback
            .client_id
            .as_deref()
            .is_some_and(|returned| returned != previous.client_id)
        {
            return Err("ChatGPT 返回的注册客户端与当前账号不匹配".into());
        }
        previous.client_id.clone()
    } else {
        callback
            .client_id
            .filter(|client_id| !client_id.trim().is_empty() && client_id != "dynamic_agent_client")
            .ok_or("ChatGPT 动态客户端注册未完成，请重新登录")?
    };

    let client = Client::builder()
        .timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "无法初始化 ChatGPT 登录连接".to_string())?;
    let tokens = exchange_code(
        &client,
        &issued_client_id,
        &callback.code,
        &verifier,
        &redirect_uri,
    )
    .await?;
    let id_token = tokens
        .id_token
        .as_deref()
        .ok_or("ChatGPT 登录没有返回身份令牌")?;
    let claims = verify_id_token(&client, id_token, &issued_client_id, Some(&nonce)).await?;
    if previous
        .as_ref()
        .is_some_and(|value| value.subject != claims.sub)
    {
        return Err("登录的 ChatGPT 账号与已连接账号不同".into());
    }
    let scopes = tokens
        .scope
        .as_deref()
        .map(scopes_from)
        .ok_or("ChatGPT 登录没有返回授权范围")?;
    let credentials = credentials_from_tokens(
        previous.as_ref(),
        issued_client_id,
        host_id,
        claims.sub,
        claims.email,
        id_token.to_string(),
        tokens,
        scopes,
    )?;
    save_credentials(&credentials)?;
    Ok(ConnectionStatus {
        connected: true,
        email: credentials.email,
    })
}

#[tauri::command]
pub fn chatgpt_connection_status() -> Result<ConnectionStatus, String> {
    let credentials = load_credentials()?;
    Ok(ConnectionStatus {
        connected: credentials.is_some(),
        email: credentials.and_then(|value| value.email),
    })
}

#[tauri::command]
pub fn chatgpt_disconnect() -> Result<(), String> {
    let entry = credential_entry()?;
    let previous = match entry.get_password() {
        Ok(value) => Some(value),
        Err(keyring::Error::NoEntry) => None,
        Err(_) => return Err("无法读取系统凭据库中的 ChatGPT 登录".into()),
    };
    if let Some(previous) = previous.as_deref() {
        if let Some((generation, chunk_count)) = parse_credential_manifest(previous) {
            delete_credential_chunks(generation, chunk_count)?;
        }
    }
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err("无法从系统凭据库移除 ChatGPT 登录".into()),
    }
}

async fn refresh_credentials(
    client: &Client,
    credentials: &mut ChatGptCredentials,
) -> Result<(), String> {
    let response = client
        .post(TOKEN_URL)
        .form(&[
            ("grant_type", "refresh_token"),
            ("client_id", credentials.client_id.as_str()),
            ("refresh_token", credentials.refresh_token.as_str()),
            ("resource", RESOURCE),
        ])
        .send()
        .await
        .map_err(|_| "无法连接 ChatGPT 登录服务以续期".to_string())?;
    if !response.status().is_success() {
        return Err(format!(
            "ChatGPT 登录已过期（HTTP {}），请重新连接",
            response.status()
        ));
    }
    let tokens = response
        .json::<OAuthTokens>()
        .await
        .map_err(|_| "ChatGPT 续期服务返回了无效令牌".to_string())?;
    let new_id_token = if let Some(id_token) = tokens.id_token.as_deref() {
        let claims = verify_id_token(client, id_token, &credentials.client_id, None).await?;
        if claims.sub != credentials.subject {
            return Err("ChatGPT 续期返回了不同的用户身份，请重新连接".into());
        }
        credentials.email = claims.email.or_else(|| credentials.email.clone());
        Some(id_token.to_string())
    } else {
        None
    };
    if let Some(scope) = tokens.scope.as_deref() {
        let scopes = scopes_from(scope);
        if !scopes.iter().any(|value| value == REQUIRED_SCOPE) {
            return Err("ChatGPT 续期后缺少计划额度调用权限，请重新连接".into());
        }
        credentials.scopes = scopes;
    }
    credentials.access_token = tokens.access_token;
    if let Some(refresh_token) = tokens.refresh_token {
        credentials.refresh_token = refresh_token;
    }
    if let Some(id_token) = new_id_token {
        credentials.id_token = id_token;
    }
    credentials.expires_at = now_unix().saturating_add(tokens.expires_in);
    save_credentials(credentials)
}

async fn access_token(state: &ChatGptAuthState) -> Result<String, String> {
    let _refresh = state.refresh_lock.lock().await;
    let mut credentials =
        load_credentials()?.ok_or("请先在 AI 设置中连接 ChatGPT 计划额度".to_string())?;
    if !credentials
        .scopes
        .iter()
        .any(|scope| scope == REQUIRED_SCOPE)
    {
        return Err("ChatGPT 登录缺少计划额度调用权限，请重新连接".into());
    }
    if credentials.expires_at <= now_unix().saturating_add(60) {
        let client = Client::builder()
            .timeout(Duration::from_secs(20))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| "无法初始化 ChatGPT 续期连接".to_string())?;
        refresh_credentials(&client, &mut credentials).await?;
    }
    Ok(credentials.access_token)
}

#[tauri::command]
pub async fn chatgpt_get_access_token(
    state: State<'_, ChatGptAuthState>,
) -> Result<String, String> {
    access_token(&state).await
}

#[tauri::command]
pub async fn chatgpt_list_models(
    state: State<'_, ChatGptAuthState>,
) -> Result<Vec<String>, String> {
    let token = access_token(&state).await?;
    list_models_with_token(&token).await
}

async fn list_models_with_token(token: &str) -> Result<Vec<String>, String> {
    let client = Client::builder()
        .timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "无法初始化 ChatGPT 模型目录连接".to_string())?;
    let response = client
        .get("https://api.openai.com/v1/models")
        .bearer_auth(token)
        .send()
        .await
        .map_err(|_| "无法获取当前 ChatGPT 账号的模型目录".to_string())?;
    if !response.status().is_success() {
        return Err(format!(
            "读取 ChatGPT 模型目录失败（HTTP {}）",
            response.status()
        ));
    }
    let catalog = response
        .json::<ModelCatalog>()
        .await
        .map_err(|_| "ChatGPT 模型目录格式无效".to_string())?;
    let models = catalog
        .models
        .into_iter()
        .filter(|model| model.visibility.as_deref() == Some("list"))
        .map(|model| model.slug)
        .filter(|slug| !slug.trim().is_empty())
        .collect();
    Ok(models)
}

#[cfg(all(test, target_os = "windows"))]
mod live_tests {
    use super::*;

    /// Manual end-to-end check using the current Windows user's Reader credential.
    /// It is ignored in normal CI runs and consumes one tiny streamed response.
    #[test]
    #[ignore = "requires a ChatGPT plan login stored by Reader; sends one minimal Responses request"]
    fn live_chatgpt_plan_models_and_responses_smoke_test() {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("Tokio runtime should initialize")
            .block_on(async {
                let auth_state = ChatGptAuthState::default();
                let token = access_token(&auth_state)
                    .await
                    .expect("Reader ChatGPT credentials should be connected and refreshable");
                let models = list_models_with_token(&token)
                    .await
                    .expect("ChatGPT model catalog request should succeed");
                let model = models
                    .first()
                    .expect("ChatGPT account should expose at least one usable model");

                let client = Client::builder()
                    .timeout(Duration::from_secs(90))
                    .redirect(reqwest::redirect::Policy::none())
                    .build()
                    .expect("Responses test client should initialize");
                let response = client
                    .post("https://api.openai.com/v1/responses")
                    .bearer_auth(&token)
                    .json(&serde_json::json!({
                        "model": model,
                        "input": [{
                            "role": "user",
                            "content": "Say exactly: Hello, world!"
                        }],
                        "store": false,
                        "stream": true,
                    }))
                    .send()
                    .await
                    .expect("ChatGPT Responses request should complete");
                let status = response.status();
                let stream = response
                    .text()
                    .await
                    .expect("ChatGPT Responses stream should be readable");
                assert!(
                    status.is_success(),
                    "ChatGPT Responses API returned HTTP {status}: {stream}"
                );
                assert!(
                    stream.contains("response.output_text.delta"),
                    "ChatGPT Responses stream should contain generated text"
                );
                assert!(
                    stream.contains("response.completed"),
                    "ChatGPT Responses stream should complete"
                );
            });
    }
}

#[cfg(test)]
mod credential_storage_tests {
    use super::*;

    #[test]
    fn credential_bundle_round_trips_large_tokens_in_small_keyring_chunks() {
        let credentials = ChatGptCredentials {
            subject: "subject".into(),
            email: Some("reader@example.test".into()),
            client_id: "oaiapp_client".into(),
            host_id: "urn:uuid:host".into(),
            id_token: "i".repeat(4_000),
            access_token: "a".repeat(5_000),
            refresh_token: "r".repeat(3_000),
            scopes: vec![REQUIRED_SCOPE.into()],
            expires_at: 1_800_000_000,
        };
        let serialized = serde_json::to_vec(&credentials).expect("credentials should serialize");
        let generation = "0123456789abcdef0123456789abcdef";
        let (manifest, chunks) = encode_credential_bundle(&serialized, generation);

        assert!(serialized.len() > 2_560);
        assert!(chunks.len() > 1);
        assert!(chunks
            .iter()
            .all(|chunk| chunk.len() <= CREDENTIAL_CHUNK_BYTES));
        assert_eq!(
            parse_credential_manifest(&manifest),
            Some((generation, chunks.len()))
        );

        let encoded = chunks.concat();
        let decoded = URL_SAFE_NO_PAD
            .decode(encoded.as_bytes())
            .expect("credential bundle should decode");
        let restored: ChatGptCredentials =
            serde_json::from_slice(&decoded).expect("credential bundle should deserialize");
        assert_eq!(restored.access_token, credentials.access_token);
        assert_eq!(restored.refresh_token, credentials.refresh_token);
        assert_eq!(restored.id_token, credentials.id_token);
    }
}
