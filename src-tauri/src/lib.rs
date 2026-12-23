use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::sync::Mutex;
use std::time::Duration;

use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_updater::UpdaterExt;

const URL_MARKER: &str = "SAYACODE WebUI: ";
const STARTUP_TIMEOUT: Duration = Duration::from_secs(60);

#[cfg(windows)]
mod win_job {
    use std::mem::{size_of, zeroed};
    use std::os::windows::io::AsRawHandle;
    use std::process::Child;

    #[repr(C)]
    struct BasicLimitInfo {
        per_process_user_time_limit: i64,
        per_job_user_time_limit: i64,
        limit_flags: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }

    #[repr(C)]
    struct IoCounters {
        _raw: [u64; 6],
    }

    #[repr(C)]
    struct ExtendedLimitInfo {
        basic: BasicLimitInfo,
        io: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }

    extern "system" {
        fn CreateJobObjectW(attrs: *const std::ffi::c_void, name: *const u16) -> isize;
        fn SetInformationJobObject(
            job: isize,
            class: i32,
            info: *const ExtendedLimitInfo,
            len: u32,
        ) -> i32;
        fn AssignProcessToJobObject(job: isize, process: isize) -> i32;
        fn CloseHandle(handle: isize) -> i32;
    }

    pub struct Job(isize);

    impl Drop for Job {
        fn drop(&mut self) {
            if self.0 != 0 {
                unsafe { CloseHandle(self.0) };
            }
        }
    }

    /// Ensure the child process is terminated by Windows if the desktop shell exits or crashes.
    pub fn bind_kill_on_close(child: &Child) -> Option<Job> {
        const JOB_OBJECT_EXTENDED_LIMIT_INFO: i32 = 9;
        const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x2000;
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job == 0 {
                return None;
            }
            let mut info: ExtendedLimitInfo = zeroed();
            info.basic.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                job,
                JOB_OBJECT_EXTENDED_LIMIT_INFO,
                &info,
                size_of::<ExtendedLimitInfo>() as u32,
            ) == 0
                || AssignProcessToJobObject(job, child.as_raw_handle() as isize) == 0
            {
                CloseHandle(job);
                return None;
            }
            Some(Job(job))
        }
    }
}

/// Holds the backend child process so it can be stopped on exit or before an update.
#[derive(Default)]
struct Backend(Mutex<Option<BackendHandle>>);

struct BackendHandle {
    child: Child,
    #[cfg(windows)]
    _job: Option<win_job::Job>,
}

impl Backend {
    fn stop(&self) {
        let handle = self.0.lock().unwrap().take();
        if let Some(mut handle) = handle {
            #[cfg(not(windows))]
            {
                // Unix 上先发 SIGTERM 等待后端排空检查点，超时再强制结束。
                let _ = Command::new("kill")
                    .arg("-TERM")
                    .arg(handle.child.id().to_string())
                    .status();
                let deadline = std::time::Instant::now() + Duration::from_secs(10);
                while std::time::Instant::now() < deadline {
                    if let Ok(Some(_)) = handle.child.try_wait() {
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(100));
                }
            }
            let _ = handle.child.kill();
            let _ = handle.child.wait();
        }
    }
}

fn backend_exe(app: &AppHandle) -> Result<PathBuf, String> {
    let name = if cfg!(windows) { "sayacode.exe" } else { "sayacode" };
    let dir = if let Ok(dev) = std::env::var("SAYACODE_BACKEND_DIR") {
        PathBuf::from(dev)
    } else {
        app.path().resource_dir().map_err(|e| e.to_string())?.join("backend")
    };
    let exe = dir.join(name);
    if exe.exists() {
        Ok(exe)
    } else {
        Err(format!("找不到后端程序：{}", exe.display()))
    }
}

fn normalize_dir_for_compare(path: &std::path::Path) -> PathBuf {
    let canonical = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    #[cfg(windows)]
    {
        let raw = canonical.to_string_lossy().to_ascii_lowercase();
        let trimmed = raw
            .strip_prefix(r"\\?\")
            .unwrap_or(&raw)
            .trim_end_matches('\\');
        PathBuf::from(trimmed)
    }
    #[cfg(not(windows))]
    {
        canonical
    }
}

/// 避免将桌面客户端的安装目录当作默认工作区（快捷方式启动时 cwd 通常等于安装目录）。
fn default_workspace_dir(app: &AppHandle) -> Option<PathBuf> {
    let cwd = std::env::current_dir().ok();
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(PathBuf::from));
    let in_install_dir = match (&cwd, &exe_dir) {
        (Some(c), Some(e)) => normalize_dir_for_compare(c) == normalize_dir_for_compare(e),
        (None, _) => true,
        _ => false,
    };
    if in_install_dir {
        app.path().home_dir().ok()
    } else {
        cwd
    }
}

/// Spawn the Python backend and wait until it prints its WebUI URL.
fn start_backend(app: &AppHandle) -> Result<Url, String> {
    let exe = backend_exe(app)?;
    let mut cmd = Command::new(&exe);
    cmd.args(["--no-open", "--port", "0"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    if let Some(workspace) = default_workspace_dir(app) {
        cmd.current_dir(&workspace);
        cmd.arg("--workspace").arg(&workspace);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn().map_err(|e| format!("启动后端失败：{e}"))?;
    let stdout = child.stdout.take().ok_or("无法读取后端输出")?;
    #[cfg(windows)]
    let job = win_job::bind_kill_on_close(&child);
    app.state::<Backend>().0.lock().unwrap().replace(BackendHandle {
        child,
        #[cfg(windows)]
        _job: job,
    });

    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut sent = false;
        // Keep draining stdout for the lifetime of the process so the pipe never fills up.
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if !sent {
                if let Some(url) = line.split(URL_MARKER).nth(1) {
                    let _ = tx.send(url.trim().to_string());
                    sent = true;
                }
            }
        }
    });
    let raw = rx
        .recv_timeout(STARTUP_TIMEOUT)
        .map_err(|_| "后端启动超时，未收到 WebUI 地址".to_string())?;
    Url::parse(&raw).map_err(|e| format!("后端返回的地址无效：{e}"))
}

fn show_error(app: &AppHandle, msg: &str) {
    app.dialog().message(msg).title("SAYACODE").blocking_show();
}

/// 启动阶段尚无窗口或插件可能未就绪，使用原生系统弹窗提示致命错误，避免静默闪退。
#[cfg(windows)]
fn show_fatal_error(msg: &str) {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(hwnd: isize, text: *const u16, caption: *const u16, utype: u32) -> i32;
    }

    const MB_OK: u32 = 0x0000_0000;
    const MB_ICONERROR: u32 = 0x0000_0010;
    let text: Vec<u16> = OsStr::new(msg)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let caption: Vec<u16> = OsStr::new("SAYACODE")
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    unsafe {
        MessageBoxW(0, text.as_ptr(), caption.as_ptr(), MB_OK | MB_ICONERROR);
    }
}

#[cfg(not(windows))]
fn show_fatal_error(msg: &str) {
    eprintln!("SAYACODE: {msg}");
}

fn format_startup_error(prefix: &str, detail: &str) -> String {
    let lower = detail.to_ascii_lowercase();
    let denied = detail.contains("拒绝访问")
        || lower.contains("os error 5")
        || lower.contains("permissiondenied")
        || lower.contains("access is denied")
        || lower.contains("0x80070005");
    if denied {
        format!(
            "{prefix}：{detail}\n\n可能是安装目录带有低完整性权限（如沙盒标记）或安全软件拦截了对 %LOCALAPPDATA% 的写入。\n请将 SAYACODE 安装到普通目录（如默认目录）后重试。"
        )
    } else {
        format!("{prefix}：{detail}")
    }
}

fn init_main_window(app: &mut tauri::App) -> Result<(), String> {
    let mut builder =
        WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
            .title("SAYACODE")
            .inner_size(1280.0, 820.0)
            .min_inner_size(900.0, 600.0);
    if let Ok(dir) = std::env::var("SAYACODE_WEBVIEW_DIR") {
        let data_dir = PathBuf::from(dir);
        std::fs::create_dir_all(&data_dir).map_err(|e| format!("创建 WebView 数据目录失败：{e}"))?;
        builder = builder.data_directory(data_dir);
    }
    builder.build().map_err(|e| e.to_string())?;
    Ok(())
}

/// Ask the user before installing an update; never restart silently, long tasks may be running.
async fn check_for_update(app: AppHandle) {
    let Ok(updater) = app.updater() else { return };
    let Ok(Some(update)) = updater.check().await else { return };
    let ask = app
        .dialog()
        .message(format!(
            "发现新版本 {}。更新会重启应用并中断正在运行的任务。是否现在更新？",
            update.version
        ))
        .title("SAYACODE 更新")
        .buttons(MessageDialogButtons::OkCancelCustom("立即更新".into(), "稍后".into()))
        .blocking_show();
    if !ask {
        return;
    }
    // The running backend would lock its own files on Windows.
    app.state::<Backend>().stop();
    match update.download_and_install(|_, _| {}, || {}).await {
        Ok(()) => app.restart(),
        Err(e) => {
            // 安装失败后恢复后端连接，避免窗口停留在已失效页面。
            let message = match start_backend(&app) {
                Ok(url) => {
                    if let Some(win) = app.get_webview_window("main") {
                        let _ = win.navigate(url);
                    }
                    format!("更新失败：{e}")
                }
                Err(restart_error) => format!("更新失败：{e}；后端未能重启：{restart_error}"),
            };
            show_error(&app, &message);
        }
    }
}

pub fn run() {
    let built = tauri::Builder::default()
        .manage(Backend::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            if let Err(err) = init_main_window(app) {
                show_fatal_error(&format_startup_error("初始化窗口失败", &err));
                app.handle().exit(1);
                return Ok(());
            }
            let handle = app.handle().clone();
            std::thread::spawn(move || match start_backend(&handle) {
                Ok(url) => {
                    if let Some(win) = handle.get_webview_window("main") {
                        let _ = win.navigate(url);
                    }
                    tauri::async_runtime::spawn(check_for_update(handle));
                }
                Err(msg) => {
                    show_error(&handle, &format_startup_error("后端启动失败", &msg));
                    handle.exit(1);
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!());

    let app = match built {
        Ok(app) => app,
        Err(err) => {
            show_fatal_error(&format_startup_error("启动 SAYACODE 失败", &err.to_string()));
            std::process::exit(1);
        }
    };

    app.run(|app, event| {
        if let RunEvent::Exit = event {
            app.state::<Backend>().stop();
        }
    });
}

