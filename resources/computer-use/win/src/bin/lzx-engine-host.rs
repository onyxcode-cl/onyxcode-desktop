//! Host de vida del motor de Windows. Electron conserva abierto un pipe exclusivo en stdin.
//! El motor conserva los dos canales de salida, pero no recibe el pipe de vida.
#![cfg_attr(windows, windows_subsystem = "windows")]

#[cfg(windows)]
mod host {
    use std::env;
    use std::ffi::OsStr;
    use std::io::{self, Read};
    use std::mem::size_of;
    use std::os::windows::fs::MetadataExt;
    use std::os::windows::process::CommandExt;
    use std::process::{self, Command, Stdio};
    use std::thread;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows::Win32::System::Threading::{GetCurrentProcess, CREATE_NO_WINDOW};

    fn join_private_job() -> windows::core::Result<()> {
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: sin nombre ni atributos heredables. El único proceso que asignamos es el propio,
        // antes de crear al motor. La estructura apunta a memoria válida durante toda la llamada.
        unsafe {
            let job = CreateJobObjectW(None, PCWSTR::null())?;
            SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                std::ptr::addr_of!(limits).cast(),
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )?;
            AssignProcessToJobObject(job, GetCurrentProcess())?;
            // HANDLE es un valor crudo. No llamar a CloseHandle: al pertenecer también al Job
            // cerrar aquí el último handle mataría al propio host. Windows lo cierra al salir
            // el proceso, incluso ante una terminación abrupta. No se hereda en el motor.
        }
        Ok(())
    }

    fn watch_parent() {
        let mut pipe = io::stdin().lock();
        let mut byte = [0u8; 1];
        loop {
            match pipe.read(&mut byte) {
                Ok(0) => process::exit(0),
                Ok(_) => continue,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(_) => process::exit(1),
            }
        }
    }

    pub fn run() -> Result<i32, Box<dyn std::error::Error>> {
        let mut args = env::args_os().skip(1);
        if args.next().as_deref() != Some(OsStr::new("serve")) {
            return Err("se requiere serve".into());
        }
        let engine = env::current_exe()?.with_file_name("opencode.exe");
        let meta = engine.symlink_metadata()?;
        if !engine.is_absolute()
            || !meta.is_file()
            || meta.len() == 0
            || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0
        {
            return Err("motor local no válido".into());
        }

        // Si Windows no permite anidar este Job, fallar antes de crear un proceso sin protección.
        join_private_job()?;
        thread::Builder::new().name("electron-stdin".into()).spawn(watch_parent)?;
        let status = Command::new(engine)
            .arg("serve")
            .args(args)
            .creation_flags(CREATE_NO_WINDOW.0)
            .stdin(Stdio::null())
            .stdout(Stdio::inherit())
            .stderr(Stdio::inherit())
            .status()?;
        Ok(status.code().unwrap_or(1))
    }
}

#[cfg(windows)]
fn main() {
    let code = host::run().unwrap_or_else(|error| {
        eprintln!("[lzx-engine-host] {error}");
        1
    });
    std::process::exit(code);
}

#[cfg(not(windows))]
fn main() {
    eprintln!("lzx-engine-host requiere Windows");
    std::process::exit(1);
}
